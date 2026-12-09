import { MongoClient } from "mongodb";
import { createHash, randomUUID } from "node:crypto";
import {
  VERSION,
  movieChanges,
  reviewChanges,
  identity,
  fallbackGroupCompatible,
  chooseReview,
  usefulComment,
  validRating,
} from "./rules.js";

const dryRun = process.argv.includes("--dry-run");
const databaseName = process.env.MONGODB_DATABASE || "peliculas-proyectos";
const client = new MongoClient(
  process.env.MONGODB_URI || "mongodb://mongo:27017",
  { serverSelectionTimeoutMS: 10000 },
);
const owner = randomUUID();
let heartbeat;
let leaseLost = false;
let locked = false;

function setField(doc, field, value) {
  const parts = field.split(".");
  let target = doc;
  for (const key of parts.slice(0, -1)) {
    if (!target[key] || typeof target[key] !== "object") target[key] = {};
    target = target[key];
  }
  target[parts.at(-1)] = value;
}

function planCleanup(movies, reviews) {
  const operations = [];
  const findings = [];
  const plan = (collection, doc, change) => {
    const { field, before, beforeExists, after, rule, reason } = change;
    operations.push({
      collection,
      documentId: doc._id,
      rule,
      field,
      before,
      beforeExists,
      after,
      reason,
      operation: "update",
    });
    setField(doc, field, after);
  };
  const remove = (collection, doc, rule, reason, canonicalId) => {
    operations.push({
      collection,
      documentId: doc._id,
      rule,
      operation: "delete",
      before: doc,
      after: null,
      reason,
      ...(canonicalId ? { canonicalId } : {}),
    });
  };
  for (const movie of movies)
    for (const change of movieChanges(movie)) plan("movies", movie, change);

  const groups = new Map();
  const byImdb = new Map();
  for (const movie of movies) {
    const key = identity(movie);
    if (key) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(movie);
    }
    if (Number.isInteger(movie.imdb?.id)) {
      if (!byImdb.has(movie.imdb.id)) byImdb.set(movie.imdb.id, []);
      byImdb.get(movie.imdb.id).push(movie);
    }
  }
  const redirects = new Map();
  const richness = (m) =>
    ["poster", "plot", "fullplot", "runtime", "released"].filter(
      (field) => m[field] != null && m[field] !== "",
    ).length;
  const byId = (a, b) => a._id.toString().localeCompare(b._id.toString());
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const runtimes = new Set(
      group.map((m) => m.runtime).filter((x) => x !== null),
    );
    if (runtimes.size > 1) continue; // Posibles versiones o montajes distintos.
    group.sort((a, b) => richness(b) - richness(a) || byId(a, b));
    const canonical = group[0];
    for (const movie of group.slice(1))
      redirects.set(movie._id.toString(), canonical._id);
  }

  // Pasada de respaldo: copias con el mismo IMDb que identity() no agrupa porque
  // les falta el año, son series sin dirección o difieren en el artículo inicial.
  const fallback = new Map();
  const fallbackMerges = [];
  const toleranceText = {
    missing_year: "una copia sin año",
    series_without_directors: "serie sin dirección registrada",
    leading_article: "título con y sin artículo inicial",
  };
  for (const [imdbId, group] of byImdb) {
    const survivors = group.filter((m) => !redirects.has(m._id.toString()));
    if (survivors.length < 2) continue;
    const tolerances = fallbackGroupCompatible(survivors);
    if (!tolerances) continue;
    // Primero la copia con año; después completitud e ID estable, como en la pasada principal.
    survivors.sort(
      (a, b) =>
        Number(Number.isInteger(b.year)) - Number(Number.isInteger(a.year)) ||
        richness(b) - richness(a) ||
        byId(a, b),
    );
    const [canonical, ...rest] = survivors;
    const fill = (field, value, reason) =>
      plan("movies", canonical, {
        field,
        before: canonical[field] ?? null,
        beforeExists: canonical[field] !== undefined,
        after: value,
        rule: "movie_duplicate_year",
        reason,
      });
    // El canónico siempre tiene año; solo puede faltarle el fin de un rango que otra copia conoce.
    const donor =
      canonical.year_end == null && rest.find((m) => m.year_end != null);
    if (donor) {
      fill(
        "year_end",
        donor.year_end,
        `Completar el fin del rango con la copia ${donor._id} antes de retirarla.`,
      );
      // La precisión acompaña al rango completado; no se pisa la del registro conservado.
      if (donor.year_precision != null && canonical.year_precision == null)
        fill(
          "year_precision",
          donor.year_precision,
          `Conservar la precisión del rango tomado de la copia ${donor._id}.`,
        );
    }
    const allowed = tolerances.map((t) => toleranceText[t]).join("; ");
    const reason =
      "Mismo IMDb, tipo y título (sin artículo inicial); años conocidos iguales, sin conflicto de duración ni de dirección" +
      (allowed ? `. Diferencia tolerada: ${allowed}` : "") +
      `. Se conserva ${canonical._id}: tiene año, mayor completitud o ID estable.`;
    for (const movie of rest) {
      redirects.set(movie._id.toString(), canonical._id);
      fallback.set(movie._id.toString(), reason);
    }
    fallbackMerges.push({
      imdbId,
      kept: canonical._id,
      removed: rest.map((m) => m._id),
      tolerances,
    });
  }
  // Resolver cadenas (A→B y B→C pasa a A→C) para no dejar referencias a películas retiradas.
  for (const [id, target] of redirects) {
    let next = target;
    while (redirects.has(next.toString())) next = redirects.get(next.toString());
    redirects.set(id, next);
  }

  const movieIds = new Set(movies.map((m) => m._id.toString()));
  const retainedReviews = [];
  for (const review of reviews) {
    if (!movieIds.has(review.movie_id?.toString())) {
      remove(
        "reviews",
        review,
        "review_orphan",
        "Película referenciada inexistente; documento completo archivado en auditoría.",
      );
      continue;
    }
    retainedReviews.push(review);
  }

  // El índice único {movie_id,user_id} puede existir (aplicación en caliente): si una
  // reasignación produciría un par repetido, el voto perdedor se borra antes de reasignar.
  const deletedReviews = new Set();
  const voteRemoval = (review, winner) => {
    deletedReviews.add(review._id.toString());
    remove(
      "reviews",
      review,
      "review_duplicate_vote",
      `Colisión usuario/película; se conserva ${winner._id}: fecha fiable más reciente, voto válido, texto útil e ID estable.`,
      winner._id,
    );
  };
  const target = (review) =>
    redirects.get(review.movie_id.toString()) ?? review.movie_id;
  const redirectedPairs = new Map();
  for (const review of retainedReviews) {
    const key = `${review.user_id}:${target(review)}`;
    if (!redirectedPairs.has(key)) redirectedPairs.set(key, []);
    redirectedPairs.get(key).push(review);
  }
  for (const group of redirectedPairs.values()) {
    if (
      group.length < 2 ||
      !group.some((r) => redirects.has(r.movie_id.toString()))
    )
      continue;
    // Elegir sobre la versión normalizada, como si la colisión se resolviera al final.
    const views = group.map((review) => ({
      ...review,
      ...Object.fromEntries(reviewChanges(review).map((c) => [c.field, c.after])),
    }));
    const winner = group[views.indexOf(chooseReview(views))];
    for (const review of group) {
      if (review === winner) continue;
      // Se registra la normalización igual que para cualquier reseña antes de archivarla.
      for (const change of reviewChanges(review)) plan("reviews", review, change);
      voteRemoval(review, winner);
    }
  }
  const survivingReviews = retainedReviews.filter(
    (r) => !deletedReviews.has(r._id.toString()),
  );
  for (const review of survivingReviews) {
    const canonicalId = redirects.get(review.movie_id.toString());
    if (canonicalId)
      plan("reviews", review, {
        field: "movie_id",
        before: review.movie_id,
        beforeExists: true,
        after: canonicalId,
        rule: "review_movie_redirect",
        reason: "Reasignar reseña antes de eliminar película redundante.",
      });
  }
  // Las referencias se reasignan antes de borrar las películas redundantes.
  for (const movie of movies) {
    const canonicalId = redirects.get(movie._id.toString());
    if (canonicalId)
      remove(
        "movies",
        movie,
        fallback.has(movie._id.toString())
          ? "movie_duplicate_incomplete"
          : "movie_duplicate",
        fallback.get(movie._id.toString()) ||
          "Mismo IMDb, título, año/rango, tipo y directores; sin conflicto de duración. Conservación por completitud e ID estable.",
        canonicalId,
      );
  }
  for (const [imdbId, group] of byImdb) {
    const survivors = group.filter((m) => !redirects.has(m._id.toString()));
    if (survivors.length > 1)
      findings.push({
        _id: `v${VERSION}:imdb:${imdbId}`,
        rule: "movie_identity_conflict",
        status: "needs_review",
        imdbId,
        documentIds: survivors.map((m) => m._id),
        reason:
          "Coincidencia IMDb con diferencias de identidad o duración: no se elimina automáticamente.",
      });
  }
  for (const review of survivingReviews)
    for (const change of reviewChanges(review)) plan("reviews", review, change);
  // Colisiones restantes: mismo usuario y misma película desde el origen (sin reasignación).
  const voteGroups = new Map();
  for (const review of survivingReviews) {
    const key = `${review.user_id}:${review.movie_id}`;
    if (!voteGroups.has(key)) voteGroups.set(key, []);
    voteGroups.get(key).push(review);
  }
  for (const group of voteGroups.values()) {
    if (group.length < 2) continue;
    const winner = chooseReview(group);
    for (const review of group) if (review !== winner) voteRemoval(review, winner);
  }
  const remaining = retainedReviews.filter(
    (r) => !deletedReviews.has(r._id.toString()),
  );
  return {
    operations,
    findings,
    fallbackMerges,
    expected: {
      movies: movies.length - redirects.size,
      reviews: remaining.length,
      pendingLlm: remaining.filter(
        (r) => !validRating(r.rating) && usefulComment(r.comment),
      ).length,
      unavailableRatings: remaining.filter(
        (r) => !validRating(r.rating) && !usefulComment(r.comment),
      ).length,
    },
  };
}

function auditId(operation) {
  return createHash("sha256")
    .update(
      [
        VERSION,
        operation.collection,
        operation.documentId,
        operation.rule,
        operation.field || "document",
      ].join(":"),
    )
    .digest("hex");
}

async function applyEntries(db, entries) {
  if (leaseLost) throw new Error("Se perdió el bloqueo exclusivo de limpieza.");
  for (const entry of entries) {
    if (
      entry.collection === "movies" &&
      entry.operation === "delete" &&
      entry.canonicalId
    ) {
      // Redirecciones previas que apuntaban a la película retirada pasan al nuevo canónico.
      await db
        .collection("movie_redirects")
        .updateMany(
          { canonicalId: entry.documentId },
          { $set: { canonicalId: entry.canonicalId, repointedVersion: VERSION } },
        );
      await db.collection("movie_redirects").updateOne(
        { _id: entry.documentId },
        {
          $setOnInsert: { canonicalId: entry.canonicalId, version: VERSION },
        },
        { upsert: true },
      );
    }
  }
  // Mantener el orden original entre colecciones (reasignar reseñas antes de borrar películas).
  let start = 0;
  while (start < entries.length) {
    let end = start + 1;
    while (
      end < entries.length &&
      entries[end].collection === entries[start].collection
    )
      end++;
    const group = entries.slice(start, end);
    await db.collection(group[0].collection).bulkWrite(
      group.map((entry) =>
        entry.operation === "delete"
          ? { deleteOne: { filter: { _id: entry.documentId } } }
          : {
              updateOne: {
                filter: { _id: entry.documentId },
                update: { $set: { [entry.field]: entry.after } },
              },
            },
      ),
      { ordered: true },
    );
    start = end;
  }
  await db
    .collection("quality_audit")
    .updateMany(
      { _id: { $in: entries.map((e) => e._id) } },
      { $set: { status: "applied", appliedAt: new Date() } },
    );
}

async function recover(db) {
  // Escritura anticipada: una interrupción entre mutación y confirmación se repite sin duplicar efectos.
  while (true) {
    const pending = await db
      .collection("quality_audit")
      .find({ version: VERSION, status: "pending" })
      .sort({ createdAt: 1, sequence: 1 })
      .limit(250)
      .toArray();
    if (!pending.length) break;
    await applyEntries(db, pending);
  }
}

async function validate(db, expected) {
  const movies = await db.collection("movies").find({}).toArray();
  const reviews = await db.collection("reviews").find({}).toArray();
  const ids = new Set(movies.map((m) => m._id.toString()));
  const pairs = new Set();
  for (const movie of movies) {
    if (movieChanges(movie).length)
      throw new Error(`Película no normalizada: ${movie._id}`);
  }
  for (const review of reviews) {
    if (!ids.has(review.movie_id?.toString()))
      throw new Error("Persisten reseñas huérfanas.");
    const key = `${review.user_id}:${review.movie_id}`;
    if (pairs.has(key)) throw new Error("Persisten votos duplicados.");
    pairs.add(key);
    if (reviewChanges(review).length)
      throw new Error(`Reseña no normalizada: ${review._id}`);
  }
  if (movies.length !== expected.movies || reviews.length !== expected.reviews)
    throw new Error("Los conteos finales no coinciden con el plan.");
  if (
    await db
      .collection("quality_audit")
      .countDocuments({ version: VERSION, status: "pending" })
  )
    throw new Error("Auditoría con operaciones sin confirmar.");
  return {
    ...expected,
    orphans: 0,
    duplicateVotes: 0,
    remainingDeterministicChanges: 0,
  };
}

async function main() {
  await client.connect();
  const db = client.db(databaseName);
  if (
    !(await db
      .collection("system_state")
      .findOne({ _id: "seed", status: "imported" }))
  )
    throw new Error("La importación inicial no terminó.");
  const state = db.collection("system_state");
  if (!dryRun) {
    if (
      !process.argv.includes("--verify") &&
      (await state.findOne({
        _id: "deterministic_cleanup",
        version: VERSION,
        status: "complete",
      }))
    ) {
      console.log(
        "[quality] Limpieza determinística ya completada; no se repite. El estado semántico se verifica por separado.",
      );
      return;
    }
    const deadline = Date.now() + 130000;
    while (!locked) {
      try {
        const lock = await state.findOneAndUpdate(
          {
            _id: "cleanup_lock",
            $or: [{ expiresAt: { $lt: new Date() } }, { owner }],
          },
          { $set: { owner, expiresAt: new Date(Date.now() + 120000) } },
          { upsert: true, returnDocument: "after" },
        );
        if (lock?.owner !== owner)
          throw new Error("Otro agente está limpiando.");
        locked = true;
      } catch (error) {
        if (error.code !== 11000) throw error;
        if (Date.now() >= deadline)
          throw new Error("Otro agente mantiene el bloqueo de limpieza.");
        // Tras una caída abrupta, esperar el vencimiento del lease antes de reanudar.
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    heartbeat = setInterval(async () => {
      try {
        const result = await state.updateOne(
          { _id: "cleanup_lock", owner },
          { $set: { expiresAt: new Date(Date.now() + 120000) } },
        );
        if (!result.matchedCount) leaseLost = true;
      } catch {
        leaseLost = true;
      }
    }, 20000);
    await state.updateOne(
      { _id: "deterministic_cleanup" },
      {
        $set: {
          version: VERSION,
          status: "running",
          owner,
          startedAt: new Date(),
        },
      },
      { upsert: true },
    );
    await db
      .collection("quality_audit")
      .createIndex({ version: 1, status: 1, createdAt: 1, sequence: 1 });
    await db.collection("quality_audit").createIndex({ rule: 1, status: 1 });
    await recover(db);
  }
  const [movies, reviews] = await Promise.all([
    db.collection("movies").find({}).toArray(),
    db.collection("reviews").find({}).toArray(),
  ]);
  const plan = planCleanup(movies, reviews);
  const counts = {};
  for (const op of plan.operations)
    counts[op.rule] = (counts[op.rule] || 0) + 1;
  console.log(
    JSON.stringify(
      {
        mode: dryRun ? "dry-run" : "apply",
        operations: plan.operations.length,
        byRule: counts,
        expected: plan.expected,
        identityConflicts: plan.findings.length,
        fallbackMerges: plan.fallbackMerges,
      },
      null,
      2,
    ),
  );
  if (dryRun) return;
  const audit = db.collection("quality_audit");
  const createdAt = new Date();
  for (let offset = 0; offset < plan.operations.length; offset += 250) {
    const entries = plan.operations
      .slice(offset, offset + 250)
      .map((op, i) => ({
        ...op,
        _id: auditId(op),
        version: VERSION,
        status: "pending",
        createdAt,
        sequence: offset + i,
      }));
    await audit.bulkWrite(
      entries.map((entry) => ({
        updateOne: {
          filter: { _id: entry._id },
          update: { $setOnInsert: entry },
          upsert: true,
        },
      })),
      { ordered: true },
    );
    const pending = await audit
      .find({ _id: { $in: entries.map((e) => e._id) }, status: "pending" })
      .sort({ sequence: 1 })
      .toArray();
    if (pending.length) await applyEntries(db, pending);
    if (offset % 5000 === 0)
      console.log(
        `[quality] ${Math.min(offset + 250, plan.operations.length)}/${plan.operations.length} operaciones procesadas`,
      );
  }
  if (plan.findings.length)
    await db.collection("quality_findings").bulkWrite(
      plan.findings.map((finding) => ({
        updateOne: {
          filter: { _id: finding._id },
          update: { $set: finding },
          upsert: true,
        },
      })),
    );
  // Hallazgos anteriores: resueltos si su IMDb ya no está en conflicto; si sigue en conflicto,
  // los reemplaza el hallazgo de esta versión y no se cuentan dos veces en /audit.
  const currentFindings = plan.findings.map((finding) => finding._id);
  const conflicted = plan.findings.map((finding) => finding.imdbId);
  const findingsCollection = db.collection("quality_findings");
  await findingsCollection.updateMany(
    {
      status: "needs_review",
      _id: { $nin: currentFindings },
      imdbId: { $nin: conflicted },
    },
    {
      $set: {
        status: "resolved",
        resolvedAt: new Date(),
        resolvedByVersion: VERSION,
      },
    },
  );
  await findingsCollection.updateMany(
    {
      status: "needs_review",
      _id: { $nin: currentFindings },
      imdbId: { $in: conflicted },
    },
    { $set: { status: "superseded", supersededByVersion: VERSION } },
  );
  const validation = await validate(db, plan.expected);
  // El índice previo no es único; se reemplaza solo después de resolver todas las colisiones.
  const indexes = await db.collection("reviews").indexes();
  const pairIndex = indexes.find(
    (i) =>
      JSON.stringify(i.key) === JSON.stringify({ movie_id: 1, user_id: 1 }),
  );
  if (pairIndex && !pairIndex.unique)
    await db.collection("reviews").dropIndex(pairIndex.name);
  await db
    .collection("reviews")
    .createIndex({ movie_id: 1, user_id: 1 }, { unique: true });
  const metrics = await audit
    .aggregate([
      { $match: { version: VERSION, status: "applied" } },
      { $group: { _id: "$rule", changes: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ])
    .toArray();
  await state.updateOne(
    { _id: "deterministic_cleanup", owner },
    {
      $set: {
        status: "complete",
        completedAt: new Date(),
        validation,
        metrics,
        unresolvedIdentityGroups: plan.findings.length,
        readyForRecommendations: false,
      },
    },
  );
  console.log("[quality] Validación final:", JSON.stringify(validation));
  console.log(
    "[quality] Etapa determinística completa. El agente semántico continúa automáticamente; las identidades ambiguas quedan clasificadas en auditoría.",
  );
}

try {
  await main();
} catch (error) {
  console.error("[quality] ERROR:", error.message);
  if (locked)
    await client
      .db(databaseName)
      .collection("system_state")
      .updateOne(
        { _id: "deterministic_cleanup", owner },
        {
          $set: {
            status: "failed",
            error: error.message,
            failedAt: new Date(),
          },
        },
      )
      .catch(() => {});
  process.exitCode = 1;
} finally {
  clearInterval(heartbeat);
  if (locked)
    await client
      .db(databaseName)
      .collection("system_state")
      .deleteOne({ _id: "cleanup_lock", owner })
      .catch(() => {});
  await client.close();
}
