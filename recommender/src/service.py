from collections import defaultdict
from datetime import datetime, timezone
import gzip
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import threading
import time

import pika
from pymongo import MongoClient, ReplaceOne

from .model import MODEL_VERSION, build_model, cards, profile, similar

log = logging.getLogger("uvicorn.error")
USER = re.compile(r"usr_(\d{4})\Z")


def valid_user(value):
    match = USER.fullmatch(value) if isinstance(value, str) else None
    return bool(match and 1 <= int(match[1]) <= 2000)


CLEANUP_STAGES = ("deterministic_cleanup", "semantic_cleanup")


def cleanup_signal(db):
    states = {s["_id"]: s for s in db.system_state.find({"_id": {"$in": list(CLEANUP_STAGES)}})}
    if any(states.get(k, {}).get("status") != "complete" for k in CLEANUP_STAGES):
        # Una etapa fallida no debe mostrarse como limpieza en curso: el frontend informa el error.
        failed = any(states.get(k, {}).get("status") == "failed" for k in CLEANUP_STAGES)
        return None, "failed" if failed else "cleaning"
    # Las marcas persistidas permiten arrancar aunque la limpieza ya haya terminado.
    payload = [{k: s.get(k) for k in ("_id", "version", "promptVersion", "completedAt", "digest")}
               for s in sorted(states.values(), key=lambda s: s["_id"])]
    signature = hashlib.sha256(json.dumps([MODEL_VERSION, payload], sort_keys=True, default=str).encode()).hexdigest()
    return signature, "indexing"


def cleanup_failure(db):
    """Etapa de limpieza fallida y su error resumido, o un diccionario vacío."""
    state = db.system_state.find_one({"_id": {"$in": list(CLEANUP_STAGES)}, "status": "failed"}, {"error": 1})
    if not state:
        return {}
    return {"failedStage": state["_id"], "error": str(state.get("error") or "Error sin detalle.")[:300]}


def save_model(path, model):
    temporary = path.with_suffix(".tmp")
    with temporary.open("wb") as raw:
        with gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=3, mtime=0) as output:
            output.write(json.dumps(model, ensure_ascii=False, separators=(",", ":")).encode())
        raw.flush()
        os.fsync(raw.fileno())
    os.replace(temporary, path)


def load_model(path, signature):
    try:
        with gzip.open(path, "rt") as source:
            model = json.load(source)
        if model["signature"] != signature or model["version"] != MODEL_VERSION:
            return None
        ids = set(model["movies"])
        if not ids or set(model["neighbors"]) != ids or set(model["quality"]) != ids:
            return None
        if any(i not in ids or i == source for source, neighbors in model["neighbors"].items() for i, _ in neighbors):
            return None
        return model
    except (OSError, EOFError, ValueError, KeyError, TypeError):
        return None


class RecommendationService:
    def __init__(self):
        self.client = MongoClient(os.getenv("MONGODB_URI", "mongodb://mongo:27017"), serverSelectionTimeoutMS=5000)
        self.db = self.client[os.getenv("MONGODB_DATABASE", "peliculas-proyectos")]
        self.path = Path(os.getenv("MODEL_DIR", "/models")) / "content-v1.json.gz"
        self.model = None
        self.users = {}
        self.similar_movies = {}
        self.status = {"ready": False, "phase": "starting", "version": MODEL_VERSION}
        self.stop = threading.Event()
        self.ready = threading.Event()
        self.lock = threading.Lock()

    def start(self):
        self.threads = [threading.Thread(target=self.prepare, daemon=True),
                        threading.Thread(target=self.events, daemon=True)]
        for thread in self.threads:
            thread.start()

    def close(self):
        self.stop.set()
        for thread in self.threads:
            thread.join(timeout=6)
        self.client.close()

    def update_status(self, phase, **extra):
        self.status = {"ready": phase == "ready", "phase": phase, "version": MODEL_VERSION, **extra}
        update = {"$set": {**self.status, "updatedAt": datetime.now(timezone.utc)}}
        # Al recuperarse, el estado persistido no debe conservar el error de una falla anterior.
        stale = {k: "" for k in ("failedStage", "error") if k not in extra}
        if stale:
            update["$unset"] = stale
        self.db.system_state.update_one({"_id": "recommendations"}, update, upsert=True)

    def prepare(self):
        while not self.stop.is_set():
            try:
                signature, phase = cleanup_signal(self.db)
                if not signature:
                    self.update_status(phase, **(cleanup_failure(self.db) if phase == "failed" else {}))
                    self.stop.wait(3)
                    continue
                started = time.monotonic()
                self.update_status("loading")
                self.path.parent.mkdir(parents=True, exist_ok=True)
                model = load_model(self.path, signature)
                reused = model is not None
                if model is None:
                    self.update_status("indexing", progress=0)
                    last_progress = -1

                    def progress(done, total):
                        nonlocal last_progress
                        percent = int(done / total * 100)
                        if percent // 10 != last_progress:
                            last_progress = percent // 10
                            self.update_status("indexing", progress=percent)
                            log.info("[recommender] Similitudes: %s/%s", done, total)

                    documents = list(self.db.movies.find({}, {k: 1 for k in (
                        "title", "year", "poster", "runtime", "imdb", "genres", "directors", "cast", "plot", "fullplot")}))
                    model = build_model(documents, progress)
                    model.update(signature=signature, builtAt=datetime.now(timezone.utc).isoformat())
                    save_model(self.path, model)
                self.update_status("profiles", reusedModel=reused)
                self.db.recommendation_profiles.create_index("modelSignature")
                profiles = {p["userId"]: p["result"] for p in self.db.recommendation_profiles.find({"modelSignature": signature})}
                missing = [f"usr_{i:04}" for i in range(1, 2001) if f"usr_{i:04}" not in profiles]
                if missing:
                    histories = defaultdict(list)
                    for review in self.db.reviews.find({"user_id": {"$in": missing}}, {
                        "user_id": 1, "movie_id": 1, "rating": 1, "rating_status": 1}):
                        histories[review["user_id"]].append(review)
                    writes = []
                    for index, user_id in enumerate(missing):
                        result = self.make_profile(model, histories[user_id])
                        profiles[user_id] = result
                        writes.append(ReplaceOne({"_id": f"{signature}:{user_id}"}, {
                            "userId": user_id, "modelSignature": signature, "result": result}, upsert=True))
                        if len(writes) == 100 or index == len(missing) - 1:
                            self.db.recommendation_profiles.bulk_write(writes)
                            writes.clear()
                            self.update_status("profiles", progress=round((index + 1) / len(missing) * 100), reusedModel=reused)
                similars = {i: cards(model, similar(model, i)) for i in model["movies"]}
                self.model, self.users, self.similar_movies = model, profiles, similars
                self.update_status("ready", reusedModel=reused, builtAt=model["builtAt"],
                                   movies=len(model["movies"]), users=len(profiles),
                                   startupSeconds=round(time.monotonic() - started, 3))
                self.ready.set()
                log.info("[recommender] Listo. Modelo %s. %s películas, %s perfiles, %.2fs",
                         "reutilizado" if reused else "construido", len(model["movies"]), len(profiles), time.monotonic() - started)
                return
            except Exception:
                log.exception("[recommender] Falló la preparación; se reintentará")
                self.status = {"ready": False, "phase": "retrying", "version": MODEL_VERSION}
                self.stop.wait(5)

    @staticmethod
    def make_profile(model, reviews):
        result = profile(model, reviews)
        result["items"] = cards(model, result["items"])
        result["updatedAt"] = datetime.now(timezone.utc).isoformat()
        return result

    def refresh_user(self, user_id):

        reviews = list(self.db.reviews.find({"user_id": user_id}, {"movie_id": 1, "rating": 1, "rating_status": 1}))
        result = self.make_profile(self.model, reviews)
        signature = self.model["signature"]
        self.db.recommendation_profiles.replace_one({"_id": f"{signature}:{user_id}"}, {
            "userId": user_id, "modelSignature": signature, "result": result}, upsert=True)
        with self.lock:
            self.users[user_id] = result

    def events(self):
        if os.getenv("DISABLE_EVENTS") == "1":
            return
        while not self.stop.is_set():
            connection = None
            try:
                connection = pika.BlockingConnection(pika.ConnectionParameters(
                    host=os.getenv("RABBITMQ_HOST", "rabbitmq"), heartbeat=60, blocked_connection_timeout=10,
                    socket_timeout=5, credentials=pika.PlainCredentials(
                        os.getenv("RABBITMQ_USER", "flix"), os.getenv("RABBITMQ_PASSWORD", "flix-local"))))
                channel = connection.channel()
                channel.exchange_declare("flix.events", exchange_type="topic", durable=True)
                channel.queue_declare("recommendations.invalid", durable=True)
                channel.queue_declare("recommendations.refresh", durable=True, arguments={
                    "x-dead-letter-exchange": "", "x-dead-letter-routing-key": "recommendations.invalid"})
                channel.queue_bind("recommendations.refresh", "flix.events", "review.persisted")
                channel.basic_qos(prefetch_count=1)
                while not self.ready.is_set() and not self.stop.is_set():
                    connection.process_data_events(time_limit=1)
                if self.stop.is_set():
                    break
                for method, properties, body in channel.consume("recommendations.refresh", inactivity_timeout=1):
                    if self.stop.is_set():
                        break
                    if method is None:
                        continue
                    try:
                        event = json.loads(body)
                        user_id = event.get("userId") if isinstance(event, dict) else None
                        if not valid_user(user_id) or event.get("type") != "review.persisted":
                            raise ValueError("Evento inválido")
                    except (ValueError, UnicodeError):
                        channel.basic_reject(method.delivery_tag, requeue=False)
                        continue
                    self.refresh_user(user_id)
                    # Confirmar después de persistir; una reentrega relee el historial.
                    channel.basic_ack(method.delivery_tag)
                    log.info("[recommender] Perfil actualizado: %s", user_id)
            except Exception:
                log.exception("[recommender] Conexión de eventos interrumpida; reintentando")
                self.stop.wait(3)
            finally:
                if connection and connection.is_open:
                    connection.close()
