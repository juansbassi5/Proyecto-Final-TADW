import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MongoClient, ObjectId } from "mongodb";
import express from "express";
import { processInteraction } from "../src/ingestion.js";
import {
  validateInteraction,
  interactionsRouter,
} from "../src/interactions.js";

test("validación rechaza tipos, spam, usuarios e IDs fuera de contrato", () => {
  const good = {
    requestId: randomUUID(),
    userId: "usr_0001",
    rating: 4,
    comment: "Una buena película.",
  };
  assert.equal(validateInteraction(good).rating, 4);
  assert.equal(validateInteraction({ ...good, comment: "áéí" }).comment, "áéí");
  assert.throws(() => validateInteraction({ ...good, comment: "🎬🎬🎬" }));
  for (const patch of [
    { rating: "5" },
    { rating: 0 },
    { rating: 6 },
    { userId: "usr_0000" },
    { userId: "usr_2001" },
    { requestId: "x" },
    { comment: "..." },
    { comment: "test" },
    { comment: "x".repeat(4001) },
    { unexpected: true },
  ])
    assert.throws(() => validateInteraction({ ...good, ...patch }));
});

test(
  "persistencia recuperable, eventos repetidos y antiguos, sin duplicados",
  { skip: !process.env.TEST_MONGODB_URI },
  async () => {
    const client = new MongoClient(process.env.TEST_MONGODB_URI);
    await client.connect();
    const db = client.db(
      "flix_test_ingestion_" + randomUUID().replaceAll("-", ""),
    );
    try {
      await db
        .collection("reviews")
        .createIndex({ movie_id: 1, user_id: 1 }, { unique: true });
      const movieId = new ObjectId();
      await db
        .collection("movies")
        .insertOne({ _id: movieId, title: "Prueba" });
      const a = {
        type: "review.submitted",
        version: 1,
        requestId: randomUUID(),
        userId: "usr_0001",
        movieId: String(movieId),
        rating: 5,
        comment: "Gran película $rating",
        acceptedAt: "2026-12-06T21:00:00.000Z",
      };
      await assert.rejects(
        processInteraction(db, a, async () => {
          throw Error("broker disconnected");
        }),
      );
      assert.equal(await db.collection("reviews").countDocuments({}), 1);
      assert.equal(
        (
          await db
            .collection("interaction_events")
            .findOne({ _id: a.requestId })
        ).status,
        "applied",
      );
      let published = 0;
      const publish = async () => {
        published++;
      };
      await processInteraction(db, a, publish);
      await processInteraction(db, a, publish);
      assert.equal(published, 1);
      let review = await db.collection("reviews").findOne({});
      assert.equal(review.comment, a.comment);
      const b = {
        ...a,
        requestId: randomUUID(),
        rating: 2,
        comment: "Cambió mi opinión.",
        acceptedAt: "2026-12-06T21:01:00.000Z",
      };
      await db.collection("reviews").updateOne(
        { _id: review._id },
        {
          $set: {
            rating_inference: { reason: "old" },
            rating_status: "imputed_llm",
          },
        },
      );
      await processInteraction(db, b, publish);
      assert.equal(await db.collection("reviews").countDocuments({}), 1);
      review = await db.collection("reviews").findOne({});
      assert.equal(review.rating, 2);
      assert.equal(review.rating_status, "user_submitted");
      assert.equal(review.rating_inference, undefined);
      const delayed = { ...a, requestId: randomUUID() };
      await processInteraction(db, delayed, publish);
      assert.equal((await db.collection("reviews").findOne({})).rating, 2);
      assert.equal(
        await processInteraction(db, { ...b, rating: 1 }, publish),
        "conflict",
      );
      const orphan = {
        ...a,
        requestId: randomUUID(),
        movieId: String(new ObjectId()),
      };
      assert.equal(await processInteraction(db, orphan, publish), "rejected");
      assert.equal(await db.collection("reviews").countDocuments({}), 1);
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
);

test(
  "API no persiste: confirma cola, bloquea preparación y conserva clave de reintento",
  { skip: !process.env.TEST_MONGODB_URI },
  async () => {
    const client = new MongoClient(process.env.TEST_MONGODB_URI);
    await client.connect();
    const db = client.db(
      "flix_test_api_ingestion_" + randomUUID().replaceAll("-", ""),
    );
    let server, readyServer;
    const old = process.env.RECOMMENDER_URL;
    try {
      let ready = false;
      const status = express();
      status.get("/status", (_q, r) => r.json({ ready }));
      readyServer = status.listen(0, "127.0.0.1");
      await new Promise((r) => readyServer.once("listening", r));
      process.env.RECOMMENDER_URL = `http://127.0.0.1:${readyServer.address().port}`;
      const submitted = [];
      const app = express();
      app.use(express.json());
      app.use(
        "/api",
        interactionsRouter(db, { submit: async (e) => submitted.push(e) }),
      );
      app.use((e, _q, r, _n) =>
        r.status(e.status || 503).json({ error: e.message }),
      );
      server = app.listen(0, "127.0.0.1");
      await new Promise((r) => server.once("listening", r));
      const base = `http://127.0.0.1:${server.address().port}/api`;
      const movieId = new ObjectId();
      await db.collection("movies").insertOne({ _id: movieId });
      const body = {
        requestId: randomUUID(),
        userId: "usr_0001",
        rating: 4,
        comment: "Muy entretenida.",
      };
      const send = () =>
        fetch(`${base}/movies/${movieId}/reviews`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      assert.equal((await send()).status, 503);
      await db.collection("system_state").insertMany([
        { _id: "deterministic_cleanup", status: "complete" },
        { _id: "semantic_cleanup", status: "complete" },
      ]);
      ready = true;
      assert.equal((await send()).status, 202);
      assert.equal(submitted.length, 1);
      assert.equal(await db.collection("reviews").countDocuments({}), 0);
      assert.equal(
        await db.collection("interaction_events").countDocuments({}),
        0,
      );
      const receipt = await fetch(`${base}/interactions/${body.requestId}`);
      assert.equal(receipt.status, 202);
      await processInteraction(db, submitted[0], async () => {});
      const saved = await fetch(`${base}/interactions/${body.requestId}`);
      assert.equal((await saved.json()).status, "persisted");
      body.rating = 3;
      assert.equal((await send()).status, 409);
    } finally {
      process.env.RECOMMENDER_URL = old;
      await new Promise((r) => server?.close(r) || r());
      await new Promise((r) => readyServer?.close(r) || r());
      await db.dropDatabase();
      await client.close();
    }
  },
);
