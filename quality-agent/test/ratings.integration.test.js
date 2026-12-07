import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { MongoClient, ObjectId } from "mongodb";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
const execute = promisify(execFile);

test(
  "worker LLM con servidor simulado: caché compartida, auditoría por reseña y reinicio sin llamadas",
  { skip: !process.env.TEST_MONGODB_URI },
  async () => {
    let calls = 0;
    const server = createServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/tags")
        return res.end(
          JSON.stringify({ models: [{ name: "test", digest: "test-digest" }] }),
        );
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const text = JSON.parse(JSON.parse(raw).prompt).review;
      calls++;
      const result = {
        rating: text.includes("disaster")
          ? 1
          : text.includes("masterpiece")
            ? 5
            : text.includes("mixed experience")
              ? 3
              : 4,
        reason: "Synthetic test response, not a real inference.",
      };
      res.end(JSON.stringify({ done: true, response: JSON.stringify(result) }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const client = new MongoClient(process.env.TEST_MONGODB_URI);
    await client.connect();
    const db = client.db(`flix_test_llm_${new ObjectId()}`);
    try {
      await db
        .collection("system_state")
        .insertOne({ _id: "deterministic_cleanup", status: "complete" });
      await db.collection("reviews").insertMany(
        [1, 2].map(() => ({
          rating: null,
          rating_status: "pending_llm",
          comment:
            "A wonderful story with memorable performances and good pacing.",
        })),
      );
      const run = () =>
        execute(
          process.execPath,
          [fileURLToPath(new URL("../src/ratings.js", import.meta.url))],
          {
            env: {
              ...process.env,
              MONGODB_URI: process.env.TEST_MONGODB_URI,
              MONGODB_DATABASE: db.databaseName,
              OLLAMA_MODEL: "test",
              OLLAMA_URL: `http://127.0.0.1:${server.address().port}`,
            },
          },
        );
      await run();
      assert.equal(calls, 4); // Tres textos de prueba + una inferencia de texto único.
      assert.equal(await db.collection("llm_cache").countDocuments(), 1);
      assert.equal(
        await db
          .collection("quality_audit")
          .countDocuments({ status: "applied", phase: "llm" }),
        2,
      );
      assert.equal(
        await db
          .collection("reviews")
          .countDocuments({ rating: 4, rating_status: "imputed_llm" }),
        2,
      );
      const audit = await db.collection("quality_audit").findOne();
      assert.equal(audit.before, null);
      assert.equal(audit.after, 4);
      assert.equal(audit.llm.digest, "test-digest");
      await run();
      assert.equal(calls, 4);
    } finally {
      await db.dropDatabase();
      await client.close();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);
