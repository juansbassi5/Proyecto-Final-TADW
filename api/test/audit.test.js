import test from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { publicValue } from "../src/audit.js";

test("auditoría conserva evidencia y tipos legibles sin publicar emails archivados", () => {
  const id = new ObjectId();
  const result = publicValue({
    documentId: id,
    createdAt: new Date("2026-12-06T19:00:00Z"),
    before: {
      rating: null,
      comment: "Original text",
      user_email: "private@example.test",
      nested: [{ email: "hidden@example.test", year: "1994è" }],
    },
    after: 4,
    llm: { model: "test", reason: "Positive sentiment" },
  });
  assert.equal(result.documentId, id.toHexString());
  assert.equal(result.createdAt, "2026-12-06T19:00:00.000Z");
  assert.deepEqual(result.before, {
    rating: null,
    comment: "Original text",
    nested: [{ year: "1994è" }],
  });
  assert.equal(result.after, 4);
  assert.equal(result.llm.reason, "Positive sentiment");
  assert.ok(!JSON.stringify(result).includes("example.test"));
});
