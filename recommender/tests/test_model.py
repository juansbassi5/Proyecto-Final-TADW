import tempfile
import unittest
from pathlib import Path

from src.model import build_model, metadata, profile, similar
from src.service import load_model, save_model, valid_user


def movie(index, genre, director, plot, rating=8, votes=1000):
    return {"_id": f"{index:024x}", "title": f"Film {index}", "genres": [genre],
            "directors": [director], "cast": [], "plot": plot,
            "imdb": {"rating": rating, "votes": votes}}


def catalog():
    return [movie(1, "Sci-Fi", "Jane Doe", "space robot planet"),
            movie(2, "Sci-Fi", "Jane Doe", "space robot mission"),
            movie(3, "Romance", "John Doe", "romantic love wedding"),
            movie(4, "Romance", "John Doe", "romantic love family"),
            movie(5, "Comedy", "Jane Smith", "funny family vacation", 10, 1),
            movie(6, "Documentary", "Ana Doe", "wildlife forest nature", 9, 100000)]


class ModelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model = build_model(catalog(), neighbors=5, block_size=2)

    def test_similars_share_content_and_exclude_self_even_on_ties(self):
        rows = similar(self.model, f"{1:024x}")
        self.assertEqual(rows[0]["id"], f"{2:024x}")
        self.assertNotIn(f"{1:024x}", [r["id"] for r in rows])
        duplicates = catalog()[:2]
        duplicates[1].update({k: v for k, v in duplicates[0].items() if k != "_id"})
        model = build_model(duplicates)
        self.assertEqual([x[0] for x in model["neighbors"][f"{2:024x}"]], [f"{1:024x}"])

    def test_personalization_changes_with_preferences_and_excludes_all_reviewed(self):
        a = profile(self.model, [{"movie_id": f"{1:024x}", "rating": 5}, {"movie_id": f"{3:024x}", "rating": 1}])
        b = profile(self.model, [{"movie_id": f"{3:024x}", "rating": 5}, {"movie_id": f"{1:024x}", "rating": 1}])
        self.assertEqual(a["items"][0]["id"], f"{2:024x}")
        self.assertEqual(b["items"][0]["id"], f"{4:024x}")
        for result in (a, b):
            self.assertFalse({f"{1:024x}", f"{3:024x}"} & {r["id"] for r in result["items"]})

    def test_imputed_ratings_have_lower_weight_and_honest_explanation(self):
        original = profile(self.model, [{"movie_id": f"{1:024x}", "rating": 5}, {"movie_id": f"{3:024x}", "rating": 5, "rating_status": "imputed_llm"}])
        self.assertEqual(original["items"][0]["id"], f"{2:024x}")
        inferred = profile(self.model, [{"movie_id": f"{3:024x}", "rating": 5, "rating_status": "imputed_llm"}])
        self.assertIn("estimada", inferred["items"][0]["reason"])

    def test_fallback_penalizes_single_perfect_vote_and_respects_seen(self):
        result = profile(self.model, [])
        self.assertEqual(result["mode"], "popular")
        self.assertLess(self.model["quality"][f"{5:024x}"], self.model["quality"][f"{6:024x}"])
        seen = profile(self.model, [{"movie_id": f"{6:024x}", "rating": None}])
        self.assertNotIn(f"{6:024x}", [r["id"] for r in seen["items"]])

    def test_missing_metadata_and_ratings_do_not_invent_similarity(self):
        model = build_model([{"_id": "a", "title": "Empty"}, {"_id": "b", "title": "Other"}])
        self.assertEqual(similar(model, "a"), [])
        self.assertEqual(len(profile(model, [])["items"]), 2)
        self.assertIn("director_janedoe", metadata(catalog()[0]))
        self.assertNotIn("director_johndoe", metadata(catalog()[0]))

    def test_persistent_artifact_rejects_wrong_generation_or_truncation(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "model.json.gz"
            model = {**self.model, "signature": "clean-v1"}
            save_model(path, model)
            self.assertEqual(load_model(path, "clean-v1"), model)
            self.assertIsNone(load_model(path, "clean-v2"))
            path.write_bytes(path.read_bytes()[:12])
            self.assertIsNone(load_model(path, "clean-v1"))

    def test_user_bounds(self):
        self.assertTrue(valid_user("usr_0001"))
        self.assertTrue(valid_user("usr_2000"))
        for value in ("usr_0000", "usr_2001", "usr_1", "usr_0001\n", None):
            self.assertFalse(valid_user(value))


if __name__ == "__main__":
    unittest.main()
