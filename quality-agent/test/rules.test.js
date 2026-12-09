import test from "node:test";
import assert from "node:assert/strict";
import {
  parseYear,
  parseRuntime,
  parseDate,
  movieChanges,
  reviewChanges,
  chooseReview,
  identity,
  titleKey,
  fallbackCompatible,
  fallbackGroupCompatible,
} from "../src/rules.js";

test("años aproximados y rangos conservan su significado", () => {
  assert.deepEqual(parseYear("circa 1994"), {
    year: 1994,
    year_precision: "approximate",
  });
  assert.deepEqual(parseYear("1994è1998"), {
    year: 1994,
    year_end: 1998,
    year_precision: "range",
  });
  assert.deepEqual(parseYear("1994è"), { year: 1994 });
  assert.equal(parseYear("desconocido").year, null);
});

test("duraciones negativas no se convierten por valor absoluto", () => {
  assert.equal(parseRuntime("1h 25m"), 85);
  assert.equal(parseRuntime("120 min"), 120);
  assert.equal(parseRuntime("1h 90m"), null);
  assert.equal(parseRuntime(-94), null);
});

test("fechas ambiguas e imprecisas no se inventan", () => {
  assert.equal(parseDate("06/04/2024").value, null);
  assert.equal(parseDate("yesterday").value, null);
  assert.equal(parseDate("circa 2023").value, null);
  assert.equal(parseDate("31/02/2024").value, null);
  assert.equal(parseDate("2024-02-31").value, null);
  assert.equal(
    parseDate("14/04/2026").value.toISOString(),
    "2026-04-14T00:00:00.000Z",
  );
  assert.equal(parseDate(1707057516000).value.getTime(), 1707057516000);
  assert.equal(
    parseDate("2015-08-30 23:27:11.263000000").value.toISOString(),
    "2015-08-30T23:27:11.263Z",
  );
});

test("spam no destruye votos válidos y textos breves no son automáticamente spam", () => {
  const changes = reviewChanges({
    rating: 4,
    comment: "test",
    date: new Date(),
  });
  assert.ok(changes.some((c) => c.field === "comment" && c.after === ""));
  assert.ok(!changes.some((c) => c.field === "rating"));
  assert.ok(
    !reviewChanges({ rating: 4, comment: "good", date: new Date() }).some(
      (c) => c.field === "comment",
    ),
  );
  assert.ok(
    reviewChanges({
      rating: 999,
      comment: "A wonderful movie with excellent acting throughout.",
      date: new Date(),
    }).some((c) => c.field === "rating_status" && c.after === "pending_llm"),
  );
});

test("IMDb fuera de escala no se divide ni recorta", () => {
  const changes = movieChanges({
    title: "  Film ",
    year: 2000,
    runtime: 90,
    genres: "Drama / Comedy|Drama",
    imdb: { rating: 70, votes: "1,208" },
  });
  assert.equal(changes.find((c) => c.field === "imdb.rating").after, null);
  assert.equal(changes.find((c) => c.field === "imdb.votes").after, 1208);
  assert.deepEqual(changes.find((c) => c.field === "genres").after, [
    "Drama",
    "Comedy",
  ]);
});

test("votos duplicados priorizan fecha fiable y tienen desempate estable", () => {
  const a = { _id: "a", rating: 5, date: null };
  const b = { _id: "b", rating: 4, date: new Date("2024-01-01") };
  const c = { _id: "c", rating: 3, date: new Date("2025-01-01") };
  assert.equal(chooseReview([a, b, c]), c);
  assert.equal(chooseReview([{ ...a, _id: "z" }, a]), a);
});

test("identidad exige evidencia adicional al título", () => {
  const m = {
    title: "Film",
    year: 2000,
    type: "movie",
    directors: ["Director"],
    imdb: { id: 100 },
  };
  assert.notEqual(identity(m), identity({ ...m, year: 2001 }));
  assert.equal(identity({ ...m, directors: [] }), null);
});

const copy = {
  title: "Film",
  year: 2000,
  runtime: 90,
  type: "movie",
  directors: ["Director"],
  imdb: { id: 100 },
};

test("respaldo por IMDb: serie sin dirección se fusiona, película sin dirección no", () => {
  const series = { ...copy, type: "series", directors: [] };
  assert.deepEqual(fallbackCompatible(series, { ...series }), [
    "series_without_directors",
  ]);
  assert.deepEqual(
    fallbackCompatible(series, { ...series, directors: ["Showrunner"] }),
    ["series_without_directors"],
  );
  assert.equal(fallbackCompatible({ ...copy, directors: [] }, copy), null);
});

test("respaldo por IMDb: se tolera una copia sin año, no dos ni años distintos", () => {
  assert.deepEqual(fallbackCompatible(copy, { ...copy, year: null }), [
    "missing_year",
  ]);
  assert.equal(
    fallbackCompatible({ ...copy, year: null }, { ...copy, year: null }),
    null,
  );
  assert.equal(fallbackCompatible(copy, { ...copy, year: 2001 }), null);
  assert.equal(
    fallbackCompatible(
      { ...copy, year_end: 2004 },
      { ...copy, year_end: 2006 },
    ),
    null,
  );
});

test("respaldo por IMDb: el artículo inicial no distingue obras", () => {
  assert.equal(titleKey("  The   Cross of Iron "), "cross of iron");
  assert.equal(titleKey("A Man"), "man");
  assert.equal(titleKey("Anatomy"), "anatomy");
  assert.deepEqual(
    fallbackCompatible(
      { ...copy, title: "The Cross of Iron" },
      { ...copy, title: "Cross of Iron" },
    ),
    ["leading_article"],
  );
});

test("respaldo por IMDb: obras distintas con el mismo IMDb no se fusionan", () => {
  assert.equal(
    fallbackCompatible(copy, { ...copy, title: "Another Film", year: null }),
    null,
  );
  assert.equal(fallbackCompatible(copy, { ...copy, runtime: 120 }), null);
  assert.equal(fallbackCompatible(copy, { ...copy, type: "series" }), null);
  assert.equal(
    fallbackCompatible(copy, { ...copy, directors: ["Someone Else"] }),
    null,
  );
  assert.equal(
    fallbackCompatible(copy, { ...copy, imdb: { id: 0 } }),
    null,
  );
  // Basta un par incompatible para conservar el grupo completo en revisión.
  assert.equal(
    fallbackGroupCompatible([copy, { ...copy, year: null }, { ...copy, year: 2001 }]),
    null,
  );
});
