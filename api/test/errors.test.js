import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { apiError } from "../src/errors.js";

test("JSON inválido y cuerpo excesivo conservan errores de cliente", async () => {
  const app = express();
  app.use(express.json({ limit: "32kb" }));
  app.post("/", (_req, res) => res.json({ ok: true }));
  app.get("/missing", (_req, _res, next) =>
    next(Object.assign(new Error("Contenido no encontrado."), { status: 404 })),
  );
  app.get("/busy", (_req, _res, next) =>
    next(Object.assign(new Error("La cola está llena."), { status: 429 })),
  );
  app.use(apiError);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const send = (body) =>
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
    assert.equal((await fetch(url + "/missing")).status, 404);
    assert.equal((await fetch(url + "/busy")).status, 429);
    const bad = await send("{");
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /JSON/);
    assert.equal(
      (await send(JSON.stringify({ comment: "🎬".repeat(4000) }))).status,
      200,
    );
    const large = await send(JSON.stringify({ comment: "x".repeat(40000) }));
    assert.equal(large.status, 413);
    assert.match((await large.json()).error, /tamaño/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
