import { userId } from "./interactions.js";
import { Router } from "express";
import { ObjectId } from "mongodb";

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  throw error;
}

function textParameter(value, name, maxLength = 120) {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > maxLength) {
    badRequest(`${name} debe ser un texto de hasta ${maxLength} caracteres.`);
  }
  return value.trim();
}

function pagination(query) {
  function integer(value, name, fallback, max) {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
      badRequest(`${name} debe ser un entero positivo.`);
    }
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number > max) {
      badRequest(`${name} no puede superar ${max}.`);
    }
    return number;
  }
  const page = integer(query.page, "page", 1, 100000);
  const limit = integer(query.limit, "limit", 20, 100);
  return { page, limit, skip: (page - 1) * limit };
}

function literalRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function titlePattern(search) {
  const letters = { a: "[aáàäâã]", e: "[eéèëê]", i: "[iíìïî]", o: "[oóòöôõ]", u: "[uúùüû]", n: "[nñ]", c: "[cç]" };
  const folded = search.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return Array.from(folded, char => letters[char] || literalRegex(char)).join("");
}

function movieId(value) {
  if (!/^[a-fA-F0-9]{24}$/.test(value))
    badRequest("El ID de película no es válido.");
  return new ObjectId(value);
}

function genreList(value) {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? [value]
      : [];
  return [
    ...new Set(
      values
        .filter((item) => typeof item === "string")
        .flatMap((item) => item.split(/[,;|/]/))
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function serializeMovie(movie) {
  return {
    ...movie,
    _id: movie._id.toHexString(),
    genres: genreList(movie.genres),
  };
}

function paged(items, total, page, limit) {
  return {
    items,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  };
}

export function catalogRouter(db) {
  const router = Router();
  const movies = db.collection("movies");
  const reviews = db.collection("reviews");

  router.use((req, _res, next) => {
    for (const name of Object.keys(req.query)) {
      if (!["page", "limit", "search", "genre"].includes(name)) {
        badRequest(`Parámetro desconocido: ${name}.`);
      }
    }
    next();
  });

  router.get("/users/:userId/sent-reviews", async (req, res) => {
    if (!userId(req.params.userId)) badRequest("Usuario inválido.");
    if (Object.keys(req.query).some(key => !["page", "limit"].includes(key))) badRequest("Parámetros inválidos.");
    res.set("Cache-Control", "no-store");
    const { page, limit, skip } = pagination(req.query);
    const events = db.collection("interaction_events");
    const filter = { "event.userId": req.params.userId, status: { $in: ["applied", "complete"] } };
    const order = { "event.acceptedAt": 1, _id: 1 };
    const [history] = await events.aggregate([
      { $match: filter },
      { $set: { version: { rating: "$event.rating", comment: "$event.comment" } } },
      { $setWindowFields: {
        partitionBy: "$event.movieId", sortBy: order,
        output: { previous: { $shift: { output: "$version", by: -1, default: null } } },
      } },
      { $match: { $expr: { $ne: ["$version", "$previous"] } } },
      { $facet: {
        rows: [{ $sort: { "event.acceptedAt": -1, _id: -1 } }, { $skip: skip }, { $limit: limit }],
        counts: [{ $count: "total" }],
      } },
    ]).toArray();
    const rows = history.rows;
    const total = history.counts[0]?.total || 0;
    const ids = rows.map(({ event }) => new ObjectId(event.movieId));
    const found = await movies.find({ _id: { $in: ids } }, { projection: { title: 1 } }).toArray();
    const titles = new Map(found.map(movie => [movie._id.toHexString(), movie.title]));
    const items = rows.map(({ _id, event }) => ({
      id: _id, movieId: event.movieId, title: titles.get(event.movieId) || null,
      rating: event.rating, comment: event.comment, date: event.acceptedAt,
    }));
    res.json(paged(items, total, page, limit));
  });

  router.get("/genres", async (_req, res) => {
    const values = await movies.distinct("genres");
    res.json({ items: genreList(values).sort((a, b) => a.localeCompare(b)) });
  });

  router.get("/movies", async (req, res) => {
    const { page, limit, skip } = pagination(req.query);
    const search = textParameter(req.query.search, "search");
    const genre = textParameter(req.query.genre, "genre", 60);
    const filter = {};
    if (search) {
      const pattern = { $regex: titlePattern(search), $options: "i" };
      const originals = await db.collection("spanish_movie_titles").distinct("_id", { label: pattern });
      filter.$or = [{ title: pattern }, { title: { $in: originals } }];
    }
    // También permite explorar géneros guardados como "Action, Drama" antes de la limpieza.
    if (genre)
      filter.genres = {
        $regex: `(?:^|[,;|/])\\s*${literalRegex(genre)}\\s*(?:[,;|/]|$)`,
        $options: "i",
      };
    const [items, total] = await Promise.all([
      movies
        .find(filter, {
          projection: {
            title: 1,
            year: 1,
            genres: 1,
            poster: 1,
            plot: 1,
            runtime: 1,
            imdb: 1,
          },
        })
        .sort({ title: 1, _id: 1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      movies.countDocuments(filter),
    ]);
    res.json(paged(items.map(serializeMovie), total, page, limit));
  });

  router.get("/movies/:id", async (req, res) => {
    const movie = await movies.findOne({ _id: movieId(req.params.id) });
    if (!movie)
      return res.status(404).json({ error: "Película no encontrada." });
    res.json(serializeMovie(movie));
  });

  router.get("/movies/:id/reviews", async (req, res) => {
    const id = movieId(req.params.id);
    const { page, limit, skip } = pagination(req.query);
    if (!(await movies.findOne({ _id: id }, { projection: { _id: 1 } }))) {
      return res.status(404).json({ error: "Película no encontrada." });
    }
    const filter = { movie_id: id };
    const [items, total] = await Promise.all([
      reviews
        .find(filter, {
          projection: {
            movie_id: 1,
            user_id: 1,
            user_name: 1,
            rating: 1,
            rating_status: 1,
            comment: 1,
            date: 1,
          },
        })
        .sort({ date: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      reviews.countDocuments(filter),
    ]);
    res.json(paged(items, total, page, limit));
  });

  return router;
}
