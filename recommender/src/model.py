"""Content retrieval prepared offline; HTTP only reads saved results."""
from collections import Counter, defaultdict
import math
import re

import numpy as np
from scipy.sparse import csr_matrix, hstack
from sklearn.feature_extraction.text import CountVectorizer
from sklearn.preprocessing import normalize

MODEL_VERSION = "content-count-v1"
NEIGHBORS = 50
PROFILE_SIZE = 24


def names(value):
    return [x.strip() for x in value if isinstance(x, str) and x.strip()] if isinstance(value, list) else []


def token(role, value):
    return role + "_" + re.sub(r"\W+", "", value.lower())


def metadata(movie):
    return " ".join(
        [token("genre", x) for x in names(movie.get("genres"))] * 3
        + [token("director", x) for x in names(movie.get("directors"))] * 2
        + [token("actor", x) for x in names(movie.get("cast"))[:5]]
    )


def counts(texts, **kwargs):
    try:
        return normalize(CountVectorizer(dtype=np.float32, **kwargs).fit_transform(texts))
    except ValueError as error:
        if "empty vocabulary" not in str(error):
            raise
        return csr_matrix((len(texts), 1), dtype=np.float32)


def valid_number(value, minimum, maximum):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and minimum <= value <= maximum


def build_model(documents, progress=lambda *_: None, neighbors=NEIGHBORS, block_size=128):
    movies = {}
    for raw in sorted(documents, key=lambda x: str(x["_id"])):
        movie = {key: raw.get(key) for key in ("title", "year", "poster", "runtime", "imdb")}
        movie.update(_id=str(raw["_id"]), genres=names(raw.get("genres")),
                     directors=names(raw.get("directors")), cast=names(raw.get("cast")),
                     plot=(raw.get("plot") or raw.get("fullplot") or "")[:3000])
        movies[movie["_id"]] = movie
    if not movies:
        raise ValueError("El catálogo saneado está vacío")
    values = list(movies.values())
    ids = list(movies)
    # Normalize each field group first: long plots must not drown out genres/directors.
    meta = counts([metadata(m) for m in values], token_pattern=r"(?u)\b\w+\b")
    plot = counts([m["plot"] for m in values], stop_words="english", max_features=20000, ngram_range=(1, 2))
    matrix = normalize(hstack([meta * math.sqrt(.75), plot * math.sqrt(.25)], format="csr"))
    ratings = [m.get("imdb") or {} for m in values]
    valid = [r for r in ratings if valid_number(r.get("rating"), 0, 10)]
    mean = float(np.mean([r["rating"] for r in valid])) if valid else 5.0
    volumes = [r["votes"] for r in valid if valid_number(r.get("votes"), 0, 1e12)]
    threshold = max(1.0, float(np.quantile(volumes, .95))) if volumes else 1.0
    quality = {}
    for movie_id, rating in zip(ids, ratings):
        r = rating.get("rating")
        v = rating.get("votes")
        v = v if valid_number(v, 0, 1e12) and valid_number(r, 0, 10) else 0
        quality[movie_id] = ((v * (r if v else mean) + threshold * mean) / (v + threshold)) / 10
    links = {}
    for offset in range(0, len(ids), block_size):
        # At most block_size × N float32 scores; never an N × N dense matrix.
        similarities = (matrix[offset:offset + block_size] @ matrix.T).toarray()
        for row, scores in enumerate(similarities):
            index = offset + row
            scores[index] = -1
            # Stable ID order breaks ties and excludes the actual ID (not simply first row).
            order = np.argsort(-scores, kind="stable")[:neighbors]
            links[ids[index]] = [[ids[j], round(float(scores[j]), 6)] for j in order if scores[j] > 0]
        progress(min(offset + block_size, len(ids)), len(ids))
    return {"version": MODEL_VERSION, "movies": movies, "neighbors": links, "quality": quality,
            "baseline": sorted(ids, key=lambda i: (-quality[i], i)),
            "parameters": {"metadataWeight": .75, "plotWeight": .25, "neighbors": neighbors,
                           "imdbMean": mean, "imdbVoteThreshold": threshold}}


def diverse(model, ranked, limit):
    selected, deferred = [], []
    directors, genres = Counter(), Counter()
    for item in ranked:
        movie = model["movies"][item["id"]]
        director = next(iter(movie["directors"]), None)
        genre = next(iter(movie["genres"]), None)
        if (director and directors[director] >= 2) or (genre and genres[genre] >= 4):
            deferred.append(item)
            continue
        selected.append(item)
        directors[director] += 1
        genres[genre] += 1
        if len(selected) == limit:
            break
    return (selected + deferred)[:limit]


def similar(model, movie_id, limit=PROFILE_SIZE):
    reference = model["movies"][movie_id]
    ranked = []
    for candidate, similarity in model["neighbors"][movie_id]:
        movie = model["movies"][candidate]
        shared_directors = sorted(set(reference["directors"]) & set(movie["directors"]))
        shared_genres = sorted(set(reference["genres"]) & set(movie["genres"]))
        reason = ("Comparte dirección: " + ", ".join(shared_directors)) if shared_directors else (
            "Géneros en común: " + ", ".join(shared_genres) if shared_genres else "Afinidad en sinopsis o reparto")
        ranked.append({"id": candidate, "score": round(similarity * (.8 + .2 * model["quality"][candidate]), 6),
                       "reason": reason})
    return sorted(ranked, key=lambda r: (-r["score"], r["id"]))[:limit]


def profile(model, reviews, limit=PROFILE_SIZE):
    seen = {str(r["movie_id"]) for r in reviews}
    positive, negative, evidence = defaultdict(float), defaultdict(float), {}
    positive_weight = negative_weight = 0.0
    for review in reviews:
        movie_id = str(review["movie_id"])
        rating = review.get("rating")
        if movie_id not in model["movies"] or not valid_number(rating, 1, 5) or rating == 3:
            continue
        inferred = review.get("rating_status") == "imputed_llm"
        weight = abs(rating - 3) * (.5 if inferred else 1)
        if rating > 3:
            positive_weight += weight
        else:
            negative_weight += weight
        for candidate, affinity in model["neighbors"][movie_id]:
            if candidate in seen:
                continue
            contribution = weight * affinity
            if rating > 3:
                positive[candidate] += contribution
                if contribution > evidence.get(candidate, (0, None, None))[0]:
                    evidence[candidate] = (contribution, movie_id, inferred)
            else:
                negative[candidate] += contribution
    ranked = []
    for candidate, score in positive.items():
        affinity = score / max(positive_weight, 1) - .5 * negative[candidate] / max(negative_weight, 1)
        if affinity <= 0:
            continue
        _, seed, inferred = evidence[candidate]
        title = model["movies"][seed]["title"]
        reason = f'Por tu reseña con puntuación estimada de «{title}»' if inferred else f'Porque calificaste bien «{title}»'
        ranked.append({"id": candidate, "score": round(affinity * (.8 + .2 * model["quality"][candidate]), 6),
                       "reason": reason, "sourceMovieId": seed})
    ranked.sort(key=lambda r: (-r["score"], r["id"]))
    mode = "personalized" if ranked else "popular"
    chosen = {r["id"] for r in ranked}
    # Fallback also respects negative evidence and never recommends a reviewed movie.
    fallback = sorted((i for i in model["baseline"] if i not in seen and i not in chosen),
                      key=lambda i: (-(model["quality"][i] - .5 * negative[i] / max(negative_weight, 1)), i))
    ranked.extend({"id": i, "score": round(model["quality"][i], 6),
                   "reason": "Selección por valoración ponderada de IMDb"} for i in fallback[:100])
    return {"mode": mode, "historyCount": len(seen), "items": diverse(model, ranked, limit)}


def cards(model, items):
    return [{**{k: model["movies"][r["id"]].get(k) for k in ("_id", "title", "year", "poster", "genres", "imdb")},
             "reason": r["reason"]} for r in items]
