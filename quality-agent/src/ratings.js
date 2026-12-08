import { MongoClient } from "mongodb";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  PROMPT_VERSION,
  textHash,
  predict,
  prepareModel,
  probe,
} from "./llm.js";

import {defaultModel, endpoint} from "../../shared/gemini.mjs";
const base = process.env.NODE_ENV === "test" && process.env.TEST_GEMINI_URL || endpoint;
let activeModel = process.env.GEMINI_MODEL || defaultModel;
const client = new MongoClient(
  process.env.MONGODB_URI || "mongodb://mongo:27017",
);
const owner = randomUUID();
let heartbeat;
let locked = false;
let leaseLost = false;
let db;

function canFallbackModel(error) {
  return (
    error.status === 503 ||
    error.status === 429 ||
    error.name === "TimeoutError" ||
    error.message === "fetch failed"
  );
}

async function apply(entry) {
  if (leaseLost) throw new Error("Se perdió el bloqueo de inferencia.");
  const result = await db.collection("reviews").updateOne(
    {
      _id: entry.documentId,
      $or: [
        { rating_status: "pending_llm", rating: null },
        { "rating_inference.auditId": entry._id },
      ],
    },
    {
      $set: {
        rating: entry.after,
        rating_status: "imputed_llm",
        rating_inference: {
          auditId: entry._id,
          model: entry.llm.model,
          digest: entry.llm.digest,
          promptVersion: PROMPT_VERSION,
          reason: entry.llm.reason,
          inferredAt: entry.createdAt,
        },
      },
    },
  );
  if (!result.matchedCount)
    throw new Error(
      `El registro ${entry.documentId} cambió durante la inferencia.`,
    );
  await db
    .collection("quality_audit")
    .updateOne(
      { _id: entry._id },
      { $set: { status: "applied", appliedAt: new Date() } },
    );
}

try {
  await client.connect();
  db = client.db(process.env.MONGODB_DATABASE || "peliculas-proyectos");
  const states = db.collection("system_state");
  const reviews = db.collection("reviews");
  if (
    !(await states.findOne({
      _id: "deterministic_cleanup",
      status: "complete",
    }))
  )
    throw new Error("Falta completar limpieza determinística.");
  if (
    (await states.findOne({
      _id: "semantic_cleanup",
      status: "complete",
      promptVersion: PROMPT_VERSION,
    })) &&
    !(await reviews.countDocuments({ rating_status: "pending_llm" }))
  ) {
    console.log(
      "[llm] Inferencia completada previamente; no se carga el modelo ni se repiten llamadas.",
    );
  } else {
    const deadline = Date.now() + 130000;
    while (!locked) {
      try {
        await states.findOneAndUpdate(
          {
            _id: "llm_lock",
            $or: [{ expiresAt: { $lt: new Date() } }, { owner }],
          },
          { $set: { owner, expiresAt: new Date(Date.now() + 120000) } },
          { upsert: true },
        );
        locked = true;
      } catch (error) {
        if (error.code !== 11000 || Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    heartbeat = setInterval(async () => {
      try {
        const result = await states.updateOne(
          { _id: "llm_lock", owner },
          { $set: { expiresAt: new Date(Date.now() + 120000) } },
        );
        if (!result.matchedCount) leaseLost = true;
      } catch {
        leaseLost = true;
      }
    }, 20000);
    await states.updateOne(
      { _id: "semantic_cleanup" },
      {
        $set: {
          status: "running",
          promptVersion: PROMPT_VERSION,
          model: activeModel,
          startedAt: new Date(),
        },
        $unset: { error: "" },
      },
      { upsert: true },
    );
    const audit = db.collection("quality_audit");
    for await (const entry of audit.find({ phase: "llm", status: "pending" }))
      await apply(entry);
    let digest;
    const switchToDefaultModel = async (reason) => {
      console.warn(
        `[llm] ${activeModel} no disponible (${reason}); cambiando a ${defaultModel}.`,
      );
      activeModel = defaultModel;
      digest = await prepareModel(base, activeModel);
      await probe(base, activeModel);
      await states.updateOne(
        { _id: "semantic_cleanup" },
        { $set: { model: activeModel, digest } },
      );
    };
    const predictBatch = async (missing) => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          return await predict(base, activeModel, missing);
        } catch (error) {
          if (
            base === endpoint &&
            activeModel !== defaultModel &&
            canFallbackModel(error)
          ) {
            await switchToDefaultModel(error.message);
            attempt = 0;
            continue;
          }
          if (attempt === 3) throw error;
          console.log(
            `[llm] Reintentando lote (${attempt}/3): ${error.message}`,
          );
          if (error.status === 503 || error.name === "TimeoutError" || error.message === "fetch failed")
            await wait(5000);
        }
      }
    };
    try {
      digest = await prepareModel(base, activeModel);
      await probe(base, activeModel);
    } catch (error) {
      if (
        base === endpoint &&
        activeModel !== defaultModel &&
        canFallbackModel(error)
      ) {
        await switchToDefaultModel(error.message);
      } else {
        throw error;
      }
    }
    const pending = await reviews
      .find({ rating_status: "pending_llm", rating: null })
      .sort({ _id: 1 })
      .toArray();
    const groups = new Map();
    for (const review of pending) {
      const key = textHash(review.comment);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(review);
    }
    console.log(
      `[llm] ${pending.length} reseñas; ${groups.size} comentarios únicos para inferir o recuperar de caché.`,
    );
    const cache = db.collection("llm_cache");
    let processed = 0;
    const entries = [...groups.entries()];
    for (let offset = 0; offset < entries.length; offset += 16) {
      const batch = entries.slice(offset, offset + 16);
      const results = new Map();
      const missing = [];
      for (let id = 0; id < batch.length; id++) {
        const [hash, group] = batch[id];
        const key = textHash(`${digest}:${PROMPT_VERSION}:${hash}`);
        const cached = await cache.findOne({ _id: key });
        if (cached) results.set(id, cached);
        else missing.push({ id, text: group[0].comment });
      }
      if (missing.length) {
        const predictions = await predictBatch(missing);
        for (const prediction of predictions) {
          const hash = batch[prediction.id][0];
          const value = {
            _id: textHash(`${digest}:${PROMPT_VERSION}:${hash}`),
            model: activeModel,
            digest,
            promptVersion: PROMPT_VERSION,
            textHash: hash,
            rating: prediction.rating,
            reason: prediction.reason.trim(),
            createdAt: new Date(),
          };
          await cache.updateOne(
            { _id: value._id },
            { $setOnInsert: value },
            { upsert: true },
          );
          results.set(prediction.id, value);
        }
      }
      for (let id = 0; id < batch.length; id++) {
        const prediction = results.get(id);
        for (const review of batch[id][1]) {
          const entry = {
            _id: `llm:${PROMPT_VERSION}:${review._id}`,
            version: `llm-${PROMPT_VERSION}`,
            phase: "llm",
            collection: "reviews",
            documentId: review._id,
            rule: "review_rating_llm",
            field: "rating",
            operation: "update",
            before: review.rating,
            after: prediction.rating,
            reason: prediction.reason,
            llm: {
              model: activeModel,
              digest,
              reason: prediction.reason,
              promptVersion: PROMPT_VERSION,
              cacheId: prediction._id,
              textHash: prediction.textHash,
            },
            status: "pending",
            createdAt: new Date(),
          };
          await audit.updateOne(
            { _id: entry._id },
            { $setOnInsert: entry },
            { upsert: true },
          );
          const stored = await audit.findOne({ _id: entry._id });
          if (stored.status === "pending") await apply(stored);
          processed++;
        }
      }
      await states.updateOne(
        { _id: "semantic_cleanup" },
        {
          $set: {
            processedThisRun: processed,
            remaining: await reviews.countDocuments({
              rating_status: "pending_llm",
            }),
            lastProgressAt: new Date(),
            digest,
          },
        },
      );
      console.log(
        `[llm] ${processed}/${pending.length} reseñas completadas (${Math.min(offset + 16, entries.length)}/${entries.length} textos únicos).`,
      );
    }
    const remaining = await reviews.countDocuments({
      rating_status: "pending_llm",
    });
    const invalid = await reviews.countDocuments({
      rating_status: "imputed_llm",
      $or: [
        { rating: { $nin: [1, 2, 3, 4, 5] } },
        { "rating_inference.reason": { $exists: false } },
      ],
    });
    if (
      remaining ||
      invalid ||
      (await audit.countDocuments({ phase: "llm", status: "pending" }))
    )
      throw new Error("La validación semántica tiene pendientes.");
    const inferred = await reviews.countDocuments({
      rating_status: "imputed_llm",
    });
    await states.updateOne(
      { _id: "semantic_cleanup" },
      {
        $set: {
          status: "complete",
          completedAt: new Date(),
          inferred,
          remaining: 0,
          digest,
        },
        $unset: { error: "" },
      },
    );
    console.log(
      `[llm] Inferencia completada y auditada: ${inferred} ratings. Estado semántico completo; el recomendador puede preparar o reutilizar su índice.`,
    );
  }
} catch (error) {
  console.error("[llm] ERROR:", error.message);
  if (locked && db)
    await db
      .collection("system_state")
      .updateOne(
        { _id: "semantic_cleanup" },
        { $set: { status: "failed", error: error.message } },
      )
      .catch(() => {});
  process.exitCode = 1;
} finally {
  clearInterval(heartbeat);
  if (locked && db)
    await db
      .collection("system_state")
      .deleteOne({ _id: "llm_lock", owner })
      .catch(() => {});
  await client.close();
}
