import test from "node:test";
import assert from "node:assert/strict";
import { MongoClient, ObjectId } from "mongodb";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
const execute = promisify(execFile);

test(
  "limpieza real: simulación sin escrituras, referencias, auditoría, índice único, reinicio y recuperación",
  { skip: !process.env.TEST_MONGODB_URI },
  async () => {
    const client = new MongoClient(process.env.TEST_MONGODB_URI);
    await client.connect();
    const db = client.db(`flix_test_cleanup_${new ObjectId()}`);
    const run = (...args) =>
      execute(
        process.execPath,
        [fileURLToPath(new URL("../src/index.js", import.meta.url)), ...args],
        {
          env: {
            ...process.env,
            MONGODB_URI: process.env.TEST_MONGODB_URI,
            MONGODB_DATABASE: db.databaseName,
          },
        },
      );
    try {
      const a = new ObjectId("000000000000000000000001");
      const b = new ObjectId("000000000000000000000002");
      const movie = {
        title: "  Film  ",
        year: "2000",
        runtime: "90 min",
        genres: "Drama|Comedy",
        directors: ["Director"],
        type: "movie",
        imdb: { id: 1, rating: "7.5", votes: "1,200" },
      };
      await db.collection("movies").insertMany([
        { ...movie, _id: a },
        { ...movie, _id: b },
      ]);
      const older = {
        _id: new ObjectId(),
        movie_id: b,
        user_id: "usr_0001",
        rating: "4",
        comment: "test",
        date: "2024-01-01",
      };
      const newer = {
        _id: new ObjectId(),
        movie_id: a,
        user_id: "usr_0001",
        rating: 5,
        comment: "A very good film with memorable performances.",
        date: "2025-01-01",
      };
      const orphan = {
        _id: new ObjectId(),
        movie_id: new ObjectId(),
        user_id: "usr_0002",
        rating: 3,
        comment: "orphan",
      };
      await db.collection("reviews").insertMany([older, newer, orphan]);
      await db
        .collection("system_state")
        .insertOne({ _id: "seed", status: "imported" });
      await run("--dry-run");
      assert.equal(await db.collection("movies").countDocuments(), 2);
      assert.equal(await db.collection("quality_audit").countDocuments(), 0);
      assert.equal(
        (await db.collection("movies").findOne({ _id: a })).title,
        "  Film  ",
      );
      await run();
      assert.equal(await db.collection("movies").countDocuments(), 1);
      assert.equal(await db.collection("reviews").countDocuments(), 1);
      assert.equal(
        (await db.collection("reviews").findOne())._id.toString(),
        newer._id.toString(),
      );
      const archived = await db
        .collection("quality_audit")
        .findOne({ rule: "review_orphan" });
      assert.equal(archived.before.comment, "orphan");
      assert.equal(archived.status, "applied");
      const redirect = await db
        .collection("quality_audit")
        .findOne({ rule: "review_movie_redirect" });
      assert.equal(redirect.before.toString(), b.toString());
      assert.equal(redirect.after.toString(), a.toString());
      await assert.rejects(
        db.collection("reviews").insertOne({ ...newer, _id: new ObjectId() }),
        (error) => error.code === 11000,
      );
      const count = await db.collection("quality_audit").countDocuments();
      await run();
      assert.equal(
        await db.collection("quality_audit").countDocuments(),
        count,
      );
      // Simular una operación registrada antes de una interrupción: su mutación no se aplicó.
      await db.collection("quality_audit").insertOne({
        _id: "recovery-fixture",
        version: 1,
        status: "pending",
        createdAt: new Date(),
        sequence: 0,
        collection: "movies",
        documentId: a,
        field: "title",
        before: "Film",
        after: "Recovered",
        operation: "update",
        rule: "recovery_test",
      });
      await run("--verify");
      assert.equal(
        (await db.collection("movies").findOne({ _id: a })).title,
        "Recovered",
      );
      assert.equal(
        (
          await db
            .collection("quality_audit")
            .findOne({ _id: "recovery-fixture" })
        ).status,
        "applied",
      );
      assert.equal(
        (
          await db
            .collection("system_state")
            .findOne({ _id: "deterministic_cleanup" })
        ).status,
        "complete",
      );
    } finally {
      // Solo se elimina la base temporal generada por esta prueba; nunca el dataset real.
      await db.dropDatabase();
      await client.close();
    }
  },
);
