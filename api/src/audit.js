import { Router } from "express";
import { ObjectId } from "mongodb";

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  throw error;
}

function number(value, fallback, maximum) {
  if (value === undefined) return fallback;
  if (
    typeof value !== "string" ||
    !/^[1-9]\d*$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) > maximum
  )
    invalid("Paginación inválida.");
  return Number(value);
}

function text(value, name) {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > 100)
    invalid(`${name} inválido.`);
  return value.trim();
}

// Las eliminaciones archivan documentos completos. La API publica solamente evidencia sin emails.
export function publicValue(value) {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof ObjectId) return value.toHexString();
  if (Array.isArray(value)) return value.map(publicValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !/email|password|token|secret/i.test(key))
        .map(([key, item]) => [key, publicValue(item)]),
    );
  return value;
}

export function auditRouter(db) {
  const router = Router();
  const audit = db.collection("quality_audit");
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get("/summary", async (_req, res) => {
    const [
      rules,
      affected,
      states,
      movies,
      reviews,
      inferred,
      remaining,
      conflicts,
      seed,
    ] = await Promise.all([
      audit
        .aggregate([
          {
            $group: {
              _id: { rule: "$rule", status: "$status" },
              count: { $sum: 1 },
            },
          },
          { $sort: { "_id.rule": 1 } },
        ])
        .toArray(),
      audit
        .aggregate([
          { $match: { status: "applied" } },
          { $group: { _id: { collection: "$collection", id: "$documentId" } } },
          { $count: "count" },
        ])
        .toArray(),
      db
        .collection("system_state")
        .find(
          { _id: { $in: ["deterministic_cleanup", "semantic_cleanup"] } },
          {
            projection: {
              _id: 1,
              status: 1,
              version: 1,
              model: 1,
              digest: 1,
              startedAt: 1,
              completedAt: 1,
              inferred: 1,
              error: 1,
              validation: 1,
            },
          },
        )
        .toArray(),
      db.collection("movies").countDocuments(),
      db.collection("reviews").countDocuments(),
      db.collection("reviews").countDocuments({ rating_status: "imputed_llm" }),
      db.collection("reviews").countDocuments({ rating_status: "pending_llm" }),
      db
        .collection("quality_findings")
        .countDocuments({ status: "needs_review" }),
      db
        .collection("system_state")
        .findOne(
          { _id: "seed" },
          { projection: { movies: 1, reviews: 1, importedAt: 1 } },
        ),
    ]);
    const metrics = new Map();
    for (const row of rules) {
      const metric = metrics.get(row._id.rule) || {
        rule: row._id.rule,
        detected: 0,
        applied: 0,
        pending: 0,
      };
      metric.detected += row.count;
      if (row._id.status === "applied") metric.applied += row.count;
      if (row._id.status === "pending") metric.pending += row.count;
      metrics.set(metric.rule, metric);
    }
    const values = [...metrics.values()];
    res.json(
      publicValue({
        updatedAt: new Date(),
        current: { movies, reviews },
        seed,
        totals: {
          operations: values.reduce((sum, r) => sum + r.detected, 0),
          applied: values.reduce((sum, r) => sum + r.applied, 0),
          pending: values.reduce((sum, r) => sum + r.pending, 0),
          affectedDocuments: affected[0]?.count || 0,
          inferred,
          remaining,
          identityConflicts: conflicts,
        },
        stages: states,
        metrics: values,
      }),
    );
  });

  router.get("/records", async (req, res) => {
    const allowed = [
      "page",
      "limit",
      "rule",
      "collection",
      "status",
      "documentId",
    ];
    for (const key of Object.keys(req.query))
      if (!allowed.includes(key)) invalid(`Parámetro desconocido: ${key}.`);
    const page = number(req.query.page, 1, 100000);
    const limit = number(req.query.limit, 10, 50);
    const filter = {};
    for (const field of ["rule", "collection", "status"]) {
      const value = text(req.query[field], field);
      if (value) filter[field] = value;
    }
    if (filter.collection && !["movies", "reviews"].includes(filter.collection))
      invalid("Colección inválida.");
    if (filter.status && !["pending", "applied"].includes(filter.status))
      invalid("Estado inválido.");
    const id = text(req.query.documentId, "documentId");
    if (id) {
      if (!/^[a-f\d]{24}$/i.test(id))
        invalid("El ID de documento debe tener 24 caracteres hexadecimales.");
      filter.documentId = new ObjectId(id);
    }
    const [records, total] = await Promise.all([
      audit
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      audit.countDocuments(filter),
    ]);
    const reviewIds = records
      .filter((r) => r.collection === "reviews")
      .map((r) => r.documentId);
    const currentReviews = await db
      .collection("reviews")
      .find(
        { _id: { $in: reviewIds } },
        { projection: { movie_id: 1, user_id: 1, comment: 1 } },
      )
      .toArray();
    const reviewMap = new Map(currentReviews.map((r) => [r._id.toString(), r]));
    const movieIds = records
      .filter((r) => r.collection === "movies")
      .map((r) => r.documentId);
    for (const row of records.filter((r) => r.collection === "reviews")) {
      const movieId =
        reviewMap.get(row.documentId.toString())?.movie_id ||
        row.before?.movie_id;
      if (movieId instanceof ObjectId) movieIds.push(movieId);
    }
    const currentMovies = await db
      .collection("movies")
      .find({ _id: { $in: movieIds } }, { projection: { title: 1 } })
      .toArray();
    const movieMap = new Map(
      currentMovies.map((m) => [m._id.toString(), m.title]),
    );
    const items = records.map((row) => {
      const review = reviewMap.get(row.documentId.toString());
      const movieId =
        row.collection === "movies"
          ? row.documentId
          : review?.movie_id || row.before?.movie_id;
      return {
        ...row,
        context: {
          title: movieMap.get(movieId?.toString()) || row.before?.title || null,
          comment:
            review?.comment ??
            (row.collection === "reviews" ? row.before?.comment : null),
          userId: review?.user_id || row.before?.user_id || null,
        },
      };
    });
    res.json(
      publicValue({
        items,
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      }),
    );
  });

  router.get("/findings", async (req, res) => {
    const page = number(req.query.page, 1, 100000);
    const limit = number(req.query.limit, 10, 50);
    const filter = { status: "needs_review" };
    const [items, total] = await Promise.all([
      db
        .collection("quality_findings")
        .find(filter)
        .sort({ _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      db.collection("quality_findings").countDocuments(filter),
    ]);
    const ids = items.flatMap((item) => item.documentIds || []);
    const movies = await db
      .collection("movies")
      .find(
        { _id: { $in: ids } },
        {
          projection: {
            title: 1,
            year: 1,
            year_end: 1,
            runtime: 1,
            directors: 1,
            type: 1,
          },
        },
      )
      .toArray();
    const byId = new Map(movies.map((movie) => [movie._id.toString(), movie]));
    res.json(
      publicValue({
        items: items.map((item) => ({
          ...item,
          movies: (item.documentIds || [])
            .map((id) => byId.get(id.toString()))
            .filter(Boolean),
        })),
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      }),
    );
  });
  return router;
}
