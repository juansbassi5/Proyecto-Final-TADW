import {defaultModel} from "../../shared/gemini.mjs";
// Comprobación descriptiva: el texto inferido también aparece con votos válidos en la semilla.
// Esos votos NO se envían al modelo y no son una evaluación sobre textos nuevos.
import { MongoClient } from "mongodb";
import { createReadStream } from "node:fs";
import { createGunzip } from "node:zlib";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { textHash } from "./llm.js";
const client = new MongoClient(
  process.env.MONGODB_URI || "mongodb://mongo:27017",
);
try {
  await client.connect();
  const db = client.db("peliculas-proyectos");
  const cache = await db
    .collection("llm_cache")
    .find({ model: process.env.GEMINI_MODEL || defaultModel })
    .toArray();
  const predictions = new Map(
    cache.map((item) => [item.textHash, item.rating]),
  );
  const lines = createInterface({
    input: createReadStream(
      process.env.REVIEWS_FILE ||
        fileURLToPath(
          new URL("../../dataset/reviews.json.gz", import.meta.url),
        ),
    ).pipe(createGunzip()),
  });
  let examples = 0,
    exact = 0,
    withinOne = 0,
    absoluteError = 0;
  const matched = new Set();
  for await (const line of lines) {
    if (!line.trim()) continue;
    const review = JSON.parse(line);
    const target =
      typeof review.rating === "string" && /^[1-5]$/.test(review.rating)
        ? Number(review.rating)
        : review.rating;
    if (!Number.isInteger(target) || target < 1 || target > 5) continue;
    const hash = textHash(review.comment);
    const prediction = predictions.get(hash);
    if (prediction === undefined) continue;
    const error = Math.abs(prediction - target);
    examples++;
    exact += Number(error === 0);
    withinOne += Number(error <= 1);
    absoluteError += error;
    matched.add(hash);
  }
  console.log(
    JSON.stringify(
      {
        cachedTexts: predictions.size,
        matchedTexts: matched.size,
        referenceReviews: examples,
        exactAgreement: examples ? exact / examples : null,
        withinOneStar: examples ? withinOne / examples : null,
        meanAbsoluteError: examples ? absoluteError / examples : null,
        limitation:
          "Consistencia con votos válidos del dataset para textos repetidos; no mide generalización ni convierte estimaciones en votos originales.",
      },
      null,
      2,
    ),
  );
} finally {
  await client.close();
}
