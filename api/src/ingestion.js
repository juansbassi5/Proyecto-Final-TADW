import { ObjectId } from "mongodb";
import { validateInteraction, fingerprint } from "./interactions.js";
export function validateEvent(event) {
  if (
    !event ||
    event.type !== "review.submitted" ||
    event.version !== 1 ||
    !/^[a-f0-9]{24}$/i.test(event.movieId) ||
    typeof event.acceptedAt !== "string" ||
    !Number.isFinite(Date.parse(event.acceptedAt))
  )
    throw new Error("Evento inválido");
  validateInteraction(
    Object.fromEntries(
      ["requestId", "userId", "rating", "comment"].map((k) => [k, event[k]]),
    ),
  );
  return event;
}
export async function processInteraction(db, incoming, publish) {
  validateEvent(incoming);
  const events = db.collection("interaction_events");
  const hash = fingerprint(incoming);
  await events.updateOne(
    { _id: incoming.requestId },
    {
      $setOnInsert: {
        event: incoming,
        fingerprint: hash,
        status: "received",
        receivedAt: new Date(),
      },
    },
    { upsert: true },
  );
  const ledger = await events.findOne({ _id: incoming.requestId });
  if (ledger.fingerprint !== hash) return "conflict";
  if (ledger.status === "complete" || ledger.status === "rejected")
    return ledger.status;
  const event = ledger.event;
  const movieId = new ObjectId(event.movieId);
  if (
    !(await db
      .collection("movies")
      .findOne({ _id: movieId }, { projection: { _id: 1 } }))
  ) {
    await events.updateOne(
      { _id: event.requestId },
      { $set: { status: "rejected", reason: "movie_missing" } },
    );
    return "rejected";
  }
  // El diario permite reintentar; la clave impide pisar una valoración más reciente.
  const key = `${event.acceptedAt}:${event.requestId}`;
  const apply = {
    $lt: [{ $ifNull: ["$last_event_key", ""] }, { $literal: key }],
  };
  const fields = {
    movie_id: movieId,
    user_id: event.userId,
    rating: event.rating,
    comment: event.comment,
    rating_status: "user_submitted",
    comment_status: "user_submitted",
    date: new Date(event.acceptedAt),
    last_event_key: key,
    last_event_id: event.requestId,
  };
  const set = Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [
      k,
      { $cond: [apply, { $literal: v }, `$${k}`] },
    ]),
  );
  set.rating_inference = { $cond: [apply, "$$REMOVE", "$rating_inference"] };
  await db
    .collection("reviews")
    .updateOne({ movie_id: movieId, user_id: event.userId }, [{ $set: set }], {
      upsert: true,
    });
  await events.updateOne(
    { _id: event.requestId },
    { $set: { status: "applied", appliedAt: new Date() } },
  );
  await publish({
    type: "review.persisted",
    version: 1,
    eventId: event.requestId,
    userId: event.userId,
    movieId: event.movieId,
  });
  await events.updateOne(
    { _id: event.requestId },
    { $set: { status: "complete", completedAt: new Date() } },
  );
  return "complete";
}
