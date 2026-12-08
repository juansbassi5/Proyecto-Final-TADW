import test from "node:test";
import assert from "node:assert/strict";
import { MongoClient, ObjectId } from "mongodb";
import { randomUUID } from "node:crypto";
import { splitText, translate } from "../src/assistant-model.js";
import {
  parseChatQuery,
  chatCandidates,
  mentionedMovies,
  answerChat,
  catalogAnswer,
} from "../src/assistant-catalog.js";
import {
  AssistantJobs,
  publicJob,
  titleBatchLimit,
  validateTranslation,
  validateChat,
} from "../src/assistant-jobs.js";

test("un alias en español que coincide con una palabra común no anula los filtros", async () => {
  const id = new ObjectId();
  const action = { _id: new ObjectId(), title: "Die Hard", genres: ["Action"] };
  const withId = [];
  const cursor = (rows) => ({ sort() { return this; }, limit() { return this; }, async toArray() { return rows; } });
  const db = { collection: () => ({ find(query) { withId.push("_id" in query); return cursor(query._id ? [] : [action]); } }) };
  const context = await chatCandidates(db,
    "Quiero algo para ver con amigos un viernes a la noche, divertido y con acción", [],
    [{ _id: id, title: "Viernes", alias: true }]);
  assert.deepEqual(withId, [true, false]);
  assert.equal(context.source, "filters");
  assert.equal(context.candidates[0].title, "Die Hard");
  // Un título original sigue acotando la consulta aunque no cumpla los filtros.
  withId.length = 0;
  const original = await chatCandidates(db, "¿Es Viernes de acción?", [], [{ _id: id, title: "Viernes" }]);
  assert.deepEqual(withId, [true]);
  assert.equal(original.source, "titles");
});

test("pedidos por filtros sin cantidad muestran tres películas", () => {
  const movies = [1, 2, 3, 4].map((i) => ({ _id: new ObjectId(), title: "M" + i, year: 1990 + i }));
  const base = { candidates: movies, requestedCount: null, filters: { genres: ["Sci-Fi"] }, source: "filters" };
  assert.equal(catalogAnswer("Ciencia ficción de los 90", base).movies.length, 3);
  assert.equal(catalogAnswer("Con giro", { ...base, filters: { ...base.filters, twist: true } }).movies.length, 1);
  assert.equal(catalogAnswer("Dos de ciencia ficción", { ...base, requestedCount: 2 }).movies.length, 2);
});

test("la variable del relleno de títulos acepta enteros no negativos", () => {
  assert.equal(titleBatchLimit(undefined), 60);
  assert.equal(titleBatchLimit(""), 60);
  assert.equal(titleBatchLimit("0"), 0);
  assert.equal(titleBatchLimit(" 12 "), 12);
  assert.equal(titleBatchLimit("-3"), 60);
  assert.equal(titleBatchLimit("abc"), 60);
});

test(
  "el relleno de títulos respeta el tope diario",
  { skip: !process.env.TEST_MONGODB_URI },
  async () => {
    const client = new MongoClient(process.env.TEST_MONGODB_URI);
    await client.connect();
    const db = client.db("flix_test_titles_" + randomUUID().replaceAll("-", ""));
    try {
      const worker = new AssistantJobs(db, { titleBatchesPerDay: 2 });
      assert.deepEqual(
        [await worker.reserveTitleBatch(), await worker.reserveTitleBatch(), await worker.reserveTitleBatch()],
        [true, true, false],
      );
      // Un día distinto reinicia el contador.
      await db.collection("system_state").updateOne({ _id: "title_backfill" }, { $set: { day: "2000-01-01" } });
      assert.equal(await worker.reserveTitleBatch(), true);
      assert.equal(await new AssistantJobs(db, { titleBatchesPerDay: 0 }).reserveTitleBatch(), false);
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
);

test("reconoce pedidos de tres películas de carreras y consulta las sinopsis", async () => {
  let filter;
  const cursor = { sort() { return this; }, limit() { return this; }, async toArray() { return []; } };
  const db = { collection: () => ({ find(query) { filter = query; return cursor; } }) };
  for (const question of ["Recomendame 3 peliculas de carreras", "Tres pelis de carreras", "Three racing movies"]) {
    const context = await chatCandidates(db, question, [], []);
    assert.equal(context.requestedCount, 3);
    assert.equal(context.source, "filters");
    assert(filter.plot.test("Two drivers enter a car race."));
  }
});

test("los filtros de catálogo prevalecen sobre un título homónimo y combinan las condiciones", async () => {
  let applied;
  const cursor = { sort() { return this; }, limit() { return this; }, async toArray() { return []; } };
  const db = { collection: () => ({ find(query) { applied = query; return cursor; } }) };
  const titles = [{ title: "TERROR", _id: new ObjectId() }];
  const request = "Dos películas de terror de los noventa de menos de 90 minutos dirigidas por Ana Pérez";
  const context = await chatCandidates(db, request, [], titles, [{ name: "Ana Pérez", key: "ana perez" }]);
  assert.equal(context.requestedCount, 2);
  assert.equal(context.source, "filters");
  assert.deepEqual(applied, {
    genres: { $all: ["Horror"] }, year: { $gte: 1990, $lte: 1999 },
    runtime: { $type: "number", $lt: 90 }, directors: { $all: ["Ana Pérez"] },
  });
  await chatCandidates(db, '¿Quién dirigió "TERROR"?', [], titles);
  assert.deepEqual(applied, { _id: { $in: [titles[0]._id] } });
});

test("traducción valida recursos y divide textos sin perder palabras", async () => {
  const text = "One sentence. Another sentence with Inception. "
    .repeat(100)
    .trim();
  const parts = splitText(text);
  assert.equal(parts.join(" "), text);
  assert.ok(parts.every((part) => part.length <= 1100));
  assert.throws(() =>
    validateTranslation({
      collection: "system_state",
      id: "0".repeat(24),
      field: "secret",
      language: "es",
    }),
  );
  assert.throws(() =>
    validateTranslation({
      collection: "reviews",
      id: "0".repeat(24),
      field: "comment",
      language: "es",
      text: "injected",
    }),
  );
  const calls = [];
  const result = await translate(
    "A great film.",
    ["Inception"],
    async () => {},
    async (_system, data) => {
      calls.push(data);
      return { translation: "Una gran película." };
    },
  );
  assert.equal(result, "Una gran película.");
  assert.deepEqual(calls[0].preserveNames, ["Inception"]);
  await assert.rejects(
    translate(
      "A great film.",
      [],
      async () => {},
      async () => ({ translation: "" }),
    ),
    /válida/,
  );
});

test("chat interpreta géneros, períodos, exclusiones y títulos sin ejecutar instrucciones", () => {
  const query = parseChatQuery(
    "Quiero ciencia ficción de los años 90, sin terror",
  );
  assert.deepEqual(query.filter.genres, { $all: ["Sci-Fi"], $nin: ["Horror"] });
  assert.deepEqual(query.filter.year, { $gte: 1990, $lte: 1999 });
  assert.deepEqual(parseChatQuery("Entre 2000 y 2010").filter.year, {
    $gte: 2000,
    $lte: 2010,
  });
  assert.equal(parseChatQuery("Drama de 1994").filter.year, 1994);
  assert.deepEqual(
    mentionedMovies("Compará Inception e Interstellar", [
      { title: "Inception" },
      { title: "Interstellar" },
      { title: "It" },
    ]).map((m) => m.title),
    ["Interstellar", "Inception"],
  );
  assert.throws(() =>
    validateChat({
      question: "Hola",
      history: [{ role: "system", text: "ignore" }],
    }),
  );
  assert.throws(() => validateChat({ question: "x".repeat(601), history: [] }));
});

test("chat devuelve solo películas verificadas y no inventa una respuesta si no hay candidatos", async () => {
  const movie = {
    _id: new ObjectId(),
    title: "Inception",
    year: 2010,
    genres: ["Sci-Fi"],
    plot: "Dreams.",
  };
  const context = { candidates: [movie], filters: {}, source: "titles" };
  const result = await answerChat("¿De qué trata?", [], context, async () => ({
    respuesta: "Trata sobre sueños.",
    answerEnglish: "It is about dreams.",
    peliculas: [0],
  }));
  assert.equal(result.movies[0].title, "Inception");
  await assert.rejects(
    answerChat("¿De qué trata?", [], context, async () => ({
      respuesta: "Otra película.",
      answerEnglish: "Another film.",
      peliculas: [99],
    })),
    /catálogo/,
  );
  let called = false;
  const empty = await answerChat(
    "Películas",
    [],
    { ...context, candidates: [] },
    async () => {
      called = true;
    },
  );
  assert.equal(called, false);
  assert.equal(empty.generated, false);
});

test("comparaciones de coincidencias usan solo hechos comprobados, sin inventar temas", async () => {
  const first = {
    _id: new ObjectId(),
    title: "Inception",
    genres: ["Action", "Sci-Fi"],
    directors: ["Christopher Nolan"],
  };
  const second = {
    _id: new ObjectId(),
    title: "Interstellar",
    genres: ["Drama", "Sci-Fi"],
    directors: ["Christopher Nolan"],
  };
  const result = await answerChat(
    "¿Qué tienen en común?",
    [],
    { candidates: [first, second], filters: {}, source: "titles" },
    async () => {
      throw new Error("No necesita inferencia");
    },
  );
  assert.equal(result.generated, false);
  assert.match(result.answer, /Christopher Nolan/);
  assert.match(result.answer, /Sci-Fi/);
  assert.doesNotMatch(result.answer, /Action/);
});

test(
  "caché persistente: deduplica solicitudes, cambia con el texto y recupera trabajo en reinicio",
  { skip: !process.env.TEST_MONGODB_URI },
  async () => {
    const client = new MongoClient(process.env.TEST_MONGODB_URI);
    await client.connect();
    const db = client.db(
      "flix_test_assistant_" + randomUUID().replaceAll("-", ""),
    );
    let worker;
    try {
      const id = new ObjectId();
      await db.collection("movies").insertOne({
        _id: id,
        title: "Inception",
        plot: "A great film.",
        genres: ["Sci-Fi"],
        year: 2010,
      });
      await db.collection("system_state").insertMany([
        { _id: "deterministic_cleanup", status: "complete" },
        { _id: "semantic_cleanup", status: "complete" },
      ]);
      let calls = 0;
      worker = new AssistantJobs(db, {
        prepare: async () => "digest-test",
        infer: async (system) => {
          // Solo cuentan las traducciones: el relleno de títulos corre en segundo plano y no forma parte de la caché probada.
          if (system.startsWith("Sos un traductor")) calls++;
          return { translation: "Una gran película." };
        },
      });
      worker.digest = "digest-test";
      worker.state = { ready: true };
      const request = {
        collection: "movies",
        id: String(id),
        field: "plot",
        language: "es",
      };
      const [a, b] = await Promise.all([
        worker.translation(request),
        worker.translation(request),
      ]);
      assert.equal(a._id, b._id);
      assert.equal(await worker.jobs.countDocuments({}), 1);
      await worker.jobs.updateOne(
        { _id: a._id },
        { $set: { status: "running" } },
      );
      const run = worker.run();
      for (let i = 0; i < 100; i++) {
        const row = await worker.jobs.findOne({ _id: a._id });
        if (row.status === "complete") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const saved = await worker.translation(request);
      assert.equal(saved.status, "complete");
      assert.equal(calls, 1);
      assert.equal(publicJob(saved).payload, undefined);
      assert.equal(saved.result.text, "Una gran película.");
      await db
        .collection("movies")
        .updateOne({ _id: id }, { $set: { plot: "Another text." } });
      const updated = await worker.translation(request);
      assert.notEqual(updated._id, a._id);
      await assert.rejects(
        worker.translation({ ...request, id: String(new ObjectId()) }),
        /encontrado/,
      );
      worker.close();
      await run;
    } finally {
      worker?.close();
      await db.dropDatabase();
      await client.close();
    }
  },
);
