from datetime import datetime, timezone
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from bson import ObjectId
from pymongo import MongoClient

from src.service import RecommendationService, cleanup_failure, cleanup_signal
from tests.test_model import catalog


@unittest.skipUnless(os.getenv("TEST_MONGODB_URI"), "Requiere MongoDB de integración")
class LifecycleTests(unittest.TestCase):
    def test_failed_cleanup_is_reported_instead_of_cleaning(self):
        client = MongoClient(os.environ["TEST_MONGODB_URI"])
        db = client["flix_test_recs_" + uuid4().hex]
        try:
            db.system_state.insert_many([
                {"_id": "deterministic_cleanup", "status": "complete", "version": 1},
                {"_id": "semantic_cleanup", "status": "failed", "error": "Falta GEMINI_API_KEY en el archivo .env."},
            ])
            self.assertEqual(cleanup_signal(db), (None, "failed"))
            self.assertEqual(cleanup_failure(db), {"failedStage": "semantic_cleanup",
                                                   "error": "Falta GEMINI_API_KEY en el archivo .env."})
            # Al reintentar, el agente vuelve a "running" y el estado deja de ser un error.
            db.system_state.update_one({"_id": "semantic_cleanup"}, {"$set": {"status": "running"}})
            self.assertEqual(cleanup_signal(db), (None, "cleaning"))
            self.assertEqual(cleanup_failure(db), {})
        finally:
            client.drop_database(db.name)
            client.close()

    def test_cold_warm_and_incremental_profile(self):
        uri = os.environ["TEST_MONGODB_URI"]
        database = "flix_test_recs_" + uuid4().hex
        client = MongoClient(uri)
        db = client[database]
        service = warm = None
        try:
            with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {
                "MONGODB_URI": uri, "MONGODB_DATABASE": database, "MODEL_DIR": folder, "DISABLE_EVENTS": "1",
            }):
                self.assertEqual(cleanup_signal(db), (None, "cleaning"))
                db.system_state.insert_one({"_id": "deterministic_cleanup", "status": "complete", "version": 1})
                self.assertEqual(cleanup_signal(db), (None, "cleaning"))
                db.system_state.insert_one({"_id": "semantic_cleanup", "status": "complete", "promptVersion": 1,
                                            "completedAt": datetime.now(timezone.utc)})
                db.movies.insert_many([{**m, "_id": ObjectId(m["_id"])} for m in catalog()])
                db.reviews.insert_one({"user_id": "usr_0001", "movie_id": ObjectId(f"{1:024x}"), "rating": 5})
                service = RecommendationService()
                service.prepare()
                self.assertTrue(service.ready.is_set())
                self.assertFalse(service.status["reusedModel"])
                self.assertEqual(service.users["usr_0001"]["items"][0]["_id"], f"{2:024x}")
                original_timestamp = Path(folder, "content-v1.json.gz").stat().st_mtime_ns
                # A persisted new review refreshes just its user; replay is harmless.
                db.reviews.insert_one({"user_id": "usr_0001", "movie_id": ObjectId(f"{2:024x}"), "rating": 1})
                other_profile = service.users["usr_0002"]
                service.refresh_user("usr_0001")
                service.refresh_user("usr_0001")
                self.assertIs(other_profile, service.users["usr_0002"])
                self.assertNotIn(f"{2:024x}", [r["_id"] for r in service.users["usr_0001"]["items"]])
                warm = RecommendationService()
                with patch("src.service.build_model", side_effect=AssertionError("Warm start must not train")), \
                     patch("src.service.profile", side_effect=AssertionError("Warm start must reuse profiles")):
                    warm.prepare()
                self.assertTrue(warm.status["reusedModel"])
                self.assertEqual(service.users, warm.users)
                self.assertEqual(Path(folder, "content-v1.json.gz").stat().st_mtime_ns, original_timestamp)
                self.assertEqual(db.recommendation_profiles.count_documents({}), 2000)
        finally:
            for item in (service, warm):
                if item:
                    item.client.close()
            client.drop_database(database)
            client.close()
