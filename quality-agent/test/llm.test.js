import test from "node:test";
import assert from "node:assert/strict";
import { validatePredictions, textHash, predict } from "../src/llm.js";

test("contrato del LLM rechaza ratings inventados, IDs repetidos y justificaciones vacías", () => {
  const inputs = [{ id: 0 }, { id: 1 }];
  const good = {
    results: [
      { id: 0, rating: 4, reason: "Praises the performances." },
      { id: 1, rating: 1, reason: "Calls the plot terrible." },
    ],
  };
  assert.equal(validatePredictions(good, inputs).length, 2);
  for (const result of [
    { ...good.results[0], rating: 6 },
    { ...good.results[0], rating: "4" },
    { ...good.results[0], reason: "" },
    { ...good.results[0], id: 1 },
  ])
    assert.throws(() =>
      validatePredictions({ results: [result, good.results[1]] }, inputs),
    );
  assert.throws(() => validatePredictions({ results: [] }, inputs));
});

test("caché identifica el texto completo y distingue comentarios diferentes", () => {
  assert.equal(textHash(" Great movie "), textHash("Great movie"));
  assert.notEqual(textHash("Great movie"), textHash("Terrible movie"));
});

test("fallas HTTP y generaciones truncadas no producen ratings de respaldo", async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-only";
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 500 });
    await assert.rejects(
      predict("http://model", "test", [{ id: 1, text: "Review" }]),
    );
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ candidates:[{finishReason:"MAX_TOKENS"}] }),
    });
    await assert.rejects(
      predict("http://model", "test", [{ id: 1, text: "Review" }]),
    );
  } finally {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
    globalThis.fetch = original;
  }
});
