from contextlib import asynccontextmanager
import re

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse

from .service import RecommendationService, valid_user

service = RecommendationService()


@asynccontextmanager
async def lifespan(app):
    service.start()
    yield
    service.close()


app = FastAPI(title="DCIC Flix · Recomendaciones", lifespan=lifespan)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/status")
def status():
    return JSONResponse(service.status, headers={"Cache-Control": "no-store"})


def require_ready():
    if not service.ready.is_set():
        raise HTTPException(503, "El recomendador se está preparando.")


@app.get("/users/{user_id}/recommendations")
def recommendations(user_id: str, limit: int = Query(12, ge=1, le=24)):
    if not valid_user(user_id):
        raise HTTPException(400, "Usuario inválido: elegí usr_0001 a usr_2000.")
    require_ready()
    result = service.users[user_id]
    return JSONResponse({**result, "userId": user_id, "items": result["items"][:limit],
                         "version": service.model["version"]}, headers={"Cache-Control": "no-store"})


@app.get("/movies/{movie_id}/similar")
def movie_similar(movie_id: str, limit: int = Query(12, ge=1, le=24)):
    if not re.fullmatch(r"[a-fA-F0-9]{24}", movie_id):
        raise HTTPException(400, "ID de película inválido.")
    require_ready()
    movie_id = movie_id.lower()
    if movie_id not in service.similar_movies:
        raise HTTPException(404, "Película no encontrada.")
    return {"movieId": movie_id, "items": service.similar_movies[movie_id][:limit], "version": service.model["version"]}
