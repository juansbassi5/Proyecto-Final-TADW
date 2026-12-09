import test from "node:test";
import assert from "node:assert/strict";
import { MongoClient, ObjectId } from "mongodb";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { VERSION } from "../src/rules.js";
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
      // Reseña sin colisión sobre la copia redundante: se reasigna al registro conservado.
      const other = {
        _id: new ObjectId(),
        movie_id: b,
        user_id: "usr_0003",
        rating: 4,
        comment: "Another review about the same film, kept after merging.",
        date: "2025-02-01",
      };
      await db.collection("reviews").insertMany([older, newer, orphan, other]);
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
      assert.equal(await db.collection("reviews").countDocuments(), 2);
      assert.equal(
        (
          await db.collection("reviews").findOne({ user_id: "usr_0001" })
        )._id.toString(),
        newer._id.toString(),
      );
      const archived = await db
        .collection("quality_audit")
        .findOne({ rule: "review_orphan" });
      assert.equal(archived.before.comment, "orphan");
      assert.equal(archived.status, "applied");
      // El voto perdedor de la copia redundante se borra en lugar de reasignarse.
      assert.equal(
        await db
          .collection("quality_audit")
          .countDocuments({ rule: "review_movie_redirect" }),
        1,
      );
      const redirect = await db
        .collection("quality_audit")
        .findOne({ rule: "review_movie_redirect" });
      assert.equal(redirect.documentId.toString(), other._id.toString());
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
        version: VERSION,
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

test(
  "aplicación en caliente: respaldo por IMDb sobre una base v1 con índice único",
  { skip: !process.env.TEST_MONGODB_URI },
  async () => {
    const client = new MongoClient(process.env.TEST_MONGODB_URI);
    await client.connect();
    const db = client.db(`flix_test_fallback_${new ObjectId()}`);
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
    const id = (n) => new ObjectId(n.toString(16).padStart(24, "0"));
    // Documentos ya normalizados por v1: la pasada nueva no debe generar normalizaciones.
    const base = {
      runtime: 90,
      genres: ["Drama"],
      type: "movie",
      directors: ["Director"],
      released: new Date("2000-01-01T00:00:00Z"),
    };
    const rich = { plot: "Plot", fullplot: "Full plot", poster: "poster.jpg" };
    const movies = [
      // Sin año pero más completa y con menor ID: igual se conserva la copia con año.
      { ...base, ...rich, _id: id(0x11), title: "Film", year: null, imdb: { id: 10, rating: 7, votes: 10 } },
      { ...base, _id: id(0x12), title: "Film", year: 1999, imdb: { id: 10, rating: 7, votes: 10 } },
      // Serie sin dirección: se conserva la más completa y se completa el rango desde la otra copia.
      { ...base, ...rich, _id: id(0x21), title: "Saga", type: "series", directors: [], year: 2006, imdb: { id: 20, rating: 8, votes: 20 } },
      { ...base, _id: id(0x22), title: "Saga", type: "series", directors: [], year: 2006, year_end: 2012, year_precision: "range", imdb: { id: 20, rating: 8, votes: 20 } },
      // Variante con artículo inicial.
      { ...base, _id: id(0x31), title: "The Cross of Iron", year: 1977, imdb: { id: 30, rating: 7, votes: 30 } },
      { ...base, _id: id(0x32), title: "Cross of Iron", year: 1977, imdb: { id: 30, rating: 7, votes: 30 } },
      // Dos obras distintas con el mismo IMDb: quedan en revisión.
      { ...base, _id: id(0x41), title: "Hamlet", year: 1948, directors: ["Laurence Olivier"], imdb: { id: 40, rating: 8, votes: 40 } },
      { ...base, _id: id(0x42), title: "Hamlet", year: 1990, directors: ["Franco Zeffirelli"], imdb: { id: 40, rating: 7, votes: 40 } },
    ];
    await db.collection("movies").insertMany(movies);
    const comment = "A long and thoughtful comment about this movie.";
    const onCanonical = {
      _id: id(0x101),
      movie_id: id(0x12),
      user_id: "usr_0001",
      rating: 2,
      comment,
      date: new Date("2024-01-01T00:00:00Z"),
    };
    const onCopy = {
      _id: id(0x102),
      movie_id: id(0x11),
      user_id: "usr_0001",
      rating: 5,
      comment,
      date: new Date("2025-01-01T00:00:00Z"),
    };
    const seriesReview = {
      _id: id(0x103),
      movie_id: id(0x22),
      user_id: "usr_0002",
      rating: 4,
      comment,
      date: new Date("2025-01-01T00:00:00Z"),
    };
    await db.collection("reviews").insertMany([onCanonical, onCopy, seriesReview]);
    // Estado de una base ya limpiada por v1, con el índice único creado.
    await db
      .collection("reviews")
      .createIndex({ movie_id: 1, user_id: 1 }, { unique: true });
    await db.collection("system_state").insertMany([
      { _id: "seed", status: "imported" },
      { _id: "deterministic_cleanup", status: "complete", version: 1 },
    ]);
    await db.collection("quality_findings").insertMany(
      [10, 20, 30, 40].map((imdbId) => ({
        _id: `v1:imdb:${imdbId}`,
        rule: "movie_identity_conflict",
        status: "needs_review",
        imdbId,
      })),
    );
    await db
      .collection("movie_redirects")
      .insertOne({ _id: id(0x99), canonicalId: id(0x11), version: 1 });
    try {
      const { stdout } = await run("--dry-run");
      const preview = JSON.parse(stdout);
      assert.equal(preview.identityConflicts, 1);
      assert.deepEqual(
        preview.fallbackMerges.map((m) => m.imdbId).sort(),
        [10, 20, 30],
      );
      assert.equal(await db.collection("movies").countDocuments(), 8);
      await run();
      const rules = Object.fromEntries(
        (
          await db
            .collection("quality_audit")
            .aggregate([{ $group: { _id: "$rule", n: { $sum: 1 } } }])
            .toArray()
        ).map((r) => [r._id, r.n]),
      );
      assert.deepEqual(rules, {
        movie_duplicate_incomplete: 3,
        movie_duplicate_year: 2,
        review_duplicate_vote: 1,
        review_movie_redirect: 2,
      });
      assert.deepEqual(
        (await db.collection("movies").find().sort({ _id: 1 }).toArray()).map(
          (m) => m._id.toString(),
        ),
        [id(0x12), id(0x21), id(0x31), id(0x41), id(0x42)].map(String),
      );
      const saga = await db.collection("movies").findOne({ _id: id(0x21) });
      assert.equal(saga.year_end, 2012);
      assert.equal(saga.year_precision, "range");
      // Gana el voto más reciente aunque esté en la copia retirada: primero se borra el otro.
      const votes = await db
        .collection("reviews")
        .find({ user_id: "usr_0001" })
        .toArray();
      assert.equal(votes.length, 1);
      assert.equal(votes[0]._id.toString(), onCopy._id.toString());
      assert.equal(votes[0].movie_id.toString(), id(0x12).toString());
      assert.equal(
        (await db.collection("reviews").findOne({ _id: seriesReview._id }))
          .movie_id.toString(),
        id(0x21).toString(),
      );
      const removed = await db
        .collection("quality_audit")
        .findOne({ rule: "movie_duplicate_incomplete", documentId: id(0x11) });
      assert.match(removed.reason, /una copia sin año/);
      assert.equal(removed.canonicalId.toString(), id(0x12).toString());
      const findings = Object.fromEntries(
        (await db.collection("quality_findings").find().toArray()).map((f) => [
          f._id,
          f.status,
        ]),
      );
      assert.deepEqual(findings, {
        "v1:imdb:10": "resolved",
        "v1:imdb:20": "resolved",
        "v1:imdb:30": "resolved",
        "v1:imdb:40": "superseded",
        [`v${VERSION}:imdb:40`]: "needs_review",
      });
      assert.equal(
        (await db.collection("movie_redirects").findOne({ _id: id(0x99) }))
          .canonicalId.toString(),
        id(0x12).toString(),
      );
      const state = await db
        .collection("system_state")
        .findOne({ _id: "deterministic_cleanup" });
      assert.equal(state.status, "complete");
      assert.equal(state.version, VERSION);
      assert.equal(state.unresolvedIdentityGroups, 1);
      // Una segunda ejecución no repite operaciones.
      const count = await db.collection("quality_audit").countDocuments();
      await run();
      assert.equal(await db.collection("quality_audit").countDocuments(), count);
    } finally {
      // Solo se elimina la base temporal generada por esta prueba; nunca el dataset real.
      await db.dropDatabase();
      await client.close();
    }
  },
);
