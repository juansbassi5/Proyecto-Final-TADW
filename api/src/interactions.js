import { Router } from "express";
import { ObjectId } from "mongodb";
import { createHash } from "node:crypto";

export const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    value,
  );
export const userId = (value) =>
  typeof value === "string" &&
  /^usr_\d{4}$/.test(value) &&
  Number(value.slice(4)) >= 1 &&
  Number(value.slice(4)) <= 2000;
export function validateInteraction(body) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some(
      (k) => !["requestId", "userId", "rating", "comment"].includes(k),
    ) ||
    !uuid(body.requestId) ||
    !userId(body.userId) ||
    !Number.isInteger(body.rating) ||
    body.rating < 1 ||
    body.rating > 5 ||
    typeof body.comment !== "string" ||
    body.comment.trim().length < 3 ||
    body.comment.length > 4000 ||
    /^(?:none|test|asdf|n\/a)$/i.test(body.comment.trim()) ||
    !/\p{L}/u.test(body.comment)
  ) {
    const error = new Error(
      "Elegí un usuario, una puntuación de 1 a 5 y escribí una reseña de 3 a 4.000 caracteres.",
    );
    error.status = 400;
    throw error;
  }
  return {
    requestId: body.requestId.toLowerCase(),
    userId: body.userId,
    rating: body.rating,
    comment: body.comment.trim(),
  };
}
export function fingerprint(event) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        event.movieId,
        event.userId,
        event.rating,
        event.comment,
      ]),
    )
    .digest("hex");
}
export function interactionsRouter(db, broker) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.get("/interactions/:id", async (req, res) => {
    if (!uuid(req.params.id))
      return res.status(400).json({ error: "Identificador inválido." });
    const event = await db
      .collection("interaction_events")
      .findOne({ _id: req.params.id.toLowerCase() });
    if (!event) return res.status(202).json({ status: "queued" });
    res.json({
      status:
        event.status === "rejected"
          ? "rejected"
          : event.status === "received"
            ? "processing"
            : "persisted",
      eventId: event._id,
      userId: event.event.userId,
      movieId: event.event.movieId,
    });
  });
  router.get("/movies/:id/my-review", async (req, res) => {
    if (
      !/^[a-f0-9]{24}$/i.test(req.params.id) ||
      !userId(req.query.userId) ||
      Object.keys(req.query).some((k) => k !== "userId")
    )
      return res.status(400).json({ error: "Usuario o película inválidos." });
    const review = await db
      .collection("reviews")
      .findOne(
        { movie_id: new ObjectId(req.params.id), user_id: req.query.userId },
        { projection: { rating: 1, comment: 1, rating_status: 1 } },
      );
    res.json({ review });
  });
  router.post("/movies/:id/reviews", async (req, res) => {
    if (Object.keys(req.query).length || !/^[a-f0-9]{24}$/i.test(req.params.id))
      return res
        .status(400)
        .json({ error: "Película o parámetros inválidos." });
    const body = validateInteraction(req.body);
    const event = {
      type: "review.submitted",
      version: 1,
      ...body,
      movieId: req.params.id.toLowerCase(),
      acceptedAt: new Date().toISOString(),
    };
    const previous = await db
      .collection("interaction_events")
      .findOne({ _id: event.requestId });
    if (previous && previous.fingerprint !== fingerprint(event))
      return res
        .status(409)
        .json({ error: "Este identificador ya se usó para otra valoración." });
    if (!previous) {
      const stages = await db.collection("system_state").countDocuments({
        _id: { $in: ["deterministic_cleanup", "semantic_cleanup"] },
        status: "complete",
      });
      let ready = false;
      try {
        const response = await fetch(
          `${process.env.RECOMMENDER_URL || "http://recommender:8000"}/status`,
          { signal: AbortSignal.timeout(2000) },
        );
        ready = response.ok && (await response.json()).ready === true;
      } catch {
        ready = false;
      }
      if (stages !== 2 || !ready)
        return res.status(503).json({
          error:
            "Esperá a que termine la preparación del catálogo para valorar.",
        });
      if (
        !(await db
          .collection("movies")
          .findOne(
            { _id: new ObjectId(event.movieId) },
            { projection: { _id: 1 } },
          ))
      )
        return res.status(404).json({ error: "Película no encontrada." });
    }
    if (previous?.status === "rejected")
      return res.status(409).json({
        error:
          "La valoración fue rechazada. Revisá los datos y volvé a enviarla.",
      });
    await broker.submit(previous?.event || event);
    res.status(202).json({
      status: "queued",
      eventId: event.requestId,
      statusUrl: `/api/interactions/${event.requestId}`,
    });
  });
  return router;
}
