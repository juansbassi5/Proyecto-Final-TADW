export const VERSION = 1;
const SPAM = new Set(["", "...", "???", "1234", "none", "asdf", "n/a", "test"]);
export const cleanText = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
export const validRating = (value) =>
  Number.isInteger(value) && value >= 1 && value <= 5;
export const usefulComment = (value) =>
  typeof value === "string" &&
  value.trim().length >= 30 &&
  !SPAM.has(value.trim().toLowerCase());

export function parseYear(value) {
  if (Number.isInteger(value) && value >= 1800 && value <= 2100)
    return { year: value };
  if (typeof value !== "string") return { year: null };
  const range = value.match(/^(\d{4})[è–-](\d{4})$/);
  if (
    range &&
    +range[1] >= 1800 &&
    +range[2] <= 2100 &&
    +range[2] >= +range[1]
  ) {
    return { year: +range[1], year_end: +range[2], year_precision: "range" };
  }
  const match = value.match(/^(circa )?(\d{4})è?$/);
  if (!match || +match[2] < 1800 || +match[2] > 2100) return { year: null };
  return {
    year: +match[2],
    ...(match[1] ? { year_precision: "approximate" } : {}),
  };
}

export function parseRuntime(value) {
  if (Number.isInteger(value)) return value > 0 ? value : null;
  if (typeof value !== "string") return null;
  const minutes = value.trim().match(/^(\d+)(?:\s*min)?$/);
  const hours = value.trim().match(/^(\d+)h\s*(\d+)m$/);
  const result = minutes
    ? +minutes[1]
    : hours && +hours[2] < 60
      ? +hours[1] * 60 + +hours[2]
      : null;
  return result > 0 ? result : null;
}

export function parseDate(value) {
  if (value === null || value === undefined)
    return { value: null, status: "unknown" };
  if (value instanceof Date)
    return Number.isNaN(value.getTime())
      ? { value: null, status: "invalid" }
      : { value, status: "exact" };
  if (typeof value === "number") {
    const date = new Date(value); // El dataset almacena epoch en milisegundos.
    return Number.isNaN(date.getTime())
      ? { value: null, status: "invalid" }
      : { value: date, status: "exact" };
  }
  if (typeof value !== "string") return { value: null, status: "invalid" };
  const dmy = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmy) {
    const [, d, m, y] = dmy.map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (
      date.getUTCFullYear() !== y ||
      date.getUTCMonth() !== m - 1 ||
      date.getUTCDate() !== d
    )
      return { value: null, status: "invalid" };
    if (d <= 12 && d !== m)
      return { value: null, status: "ambiguous_day_month" };
    return { value: date, status: "exact" };
  }
  if (/^(yesterday|circa \d{4})$/.test(value))
    return { value: null, status: "imprecise" };
  // ISO explícito, también el formato de lastupdated de sample_mflix. Siempre UTC.
  if (
    /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(
      value,
    )
  ) {
    let iso = value.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1");
    if (iso.length > 10 && !/(Z|[+-]\d{2}:\d{2})$/.test(iso)) iso += "Z";
    const date = new Date(iso);
    const parts = value.slice(0, 10).split("-").map(Number);
    const check = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    if (
      !Number.isNaN(date.getTime()) &&
      check.getUTCFullYear() === parts[0] &&
      check.getUTCMonth() === parts[1] - 1 &&
      check.getUTCDate() === parts[2]
    )
      return { value: date, status: "exact" };
  }
  return { value: null, status: "invalid" };
}

export function getField(doc, path) {
  return path.split(".").reduce((value, key) => value?.[key], doc);
}

function equals(a, b) {
  if (a instanceof Date || b instanceof Date)
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  return JSON.stringify(a) === JSON.stringify(b);
}

function changes(doc) {
  const result = [];
  const add = (field, after, rule, reason) => {
    const before = getField(doc, field);
    if (!equals(before, after))
      result.push({
        field,
        before: before ?? null,
        beforeExists: before !== undefined,
        after,
        rule,
        reason,
      });
  };
  return { result, add };
}

export function movieChanges(movie) {
  const { result, add } = changes(movie);
  add(
    "title",
    cleanText(movie.title),
    "movie_title",
    "Quitar espacios sobrantes sin alterar el contenido del título.",
  );
  for (const [field, value] of Object.entries(parseYear(movie.year)))
    add(
      field,
      value,
      "movie_year",
      "Normalizar año; conservar aproximación y extremos de rangos.",
    );
  add(
    "runtime",
    parseRuntime(movie.runtime),
    "movie_runtime",
    "Convertir duración explícita a minutos; valores no verificables quedan desconocidos.",
  );
  const source = Array.isArray(movie.genres)
    ? movie.genres
    : typeof movie.genres === "string"
      ? [movie.genres]
      : [];
  const genres = [
    ...new Set(
      source
        .filter((x) => typeof x === "string")
        .flatMap((x) => x.split(/[,;|/]/))
        .map(cleanText)
        .filter(Boolean),
    ),
  ];
  add(
    "genres",
    genres,
    "movie_genres",
    "Unificar géneros en una lista sin vacíos ni repetidos.",
  );
  const raw = movie.imdb?.rating;
  const number =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim())
        ? Number(raw)
        : null;
  add(
    "imdb.rating",
    number !== null && number >= 0 && number <= 10 ? number : null,
    "movie_imdb_rating",
    "Rating IMDb numérico 0–10; no adivinar factores ni recortar valores inválidos.",
  );
  const votes = movie.imdb?.votes;
  const count =
    typeof votes === "string" && /^(\d+|\d{1,3}(?:,\d{3})+)$/.test(votes.trim())
      ? Number(votes.replaceAll(",", ""))
      : votes;
  add(
    "imdb.votes",
    Number.isSafeInteger(count) && count >= 0 ? count : null,
    "movie_imdb_votes",
    "Convertir votos y separadores de miles a entero no negativo.",
  );
  for (const field of ["released", "lastupdated"]) {
    if (movie[field] === undefined) continue;
    const parsed = parseDate(movie[field]);
    add(
      field,
      parsed.value,
      "movie_date",
      "Guardar fecha recuperable como BSON Date UTC; no inventar fechas.",
    );
  }
  return result;
}

export function reviewChanges(review) {
  const { result, add } = changes(review);
  const raw = review.rating;
  const score =
    typeof raw === "string" && /^[1-5]$/.test(raw.trim()) ? Number(raw) : raw;
  const valid = validRating(score);
  add(
    "rating",
    valid ? score : null,
    "review_rating",
    "Aceptar solo enteros 1–5; inferencia semántica pendiente para valores inválidos.",
  );
  if (!valid)
    add(
      "rating_status",
      usefulComment(review.comment) ? "pending_llm" : "unavailable",
      "review_rating_status",
      "Distinguir candidatos al LLM de textos sin evidencia suficiente.",
    );
  const comment =
    typeof review.comment === "string" ? review.comment.trim() : "";
  if (SPAM.has(comment.toLowerCase())) {
    add(
      "comment",
      "",
      "review_spam",
      "Retirar texto basura conservando el voto y evidencia del texto original en auditoría.",
    );
    add(
      "comment_status",
      "spam",
      "review_spam_status",
      "Clasificar comentario basura; no descartar el voto válido.",
    );
  }
  const date = parseDate(review.date);
  add(
    "date",
    date.value,
    "review_date",
    "Convertir a BSON Date UTC solo fechas verificables.",
  );
  if (date.status !== "exact")
    add(
      "date_status",
      review.date_status || date.status,
      "review_date_status",
      "Conservar el motivo por el que no se conoce una fecha exacta.",
    );
  return result;
}

export function identity(movie) {
  if (
    !Number.isInteger(movie.imdb?.id) ||
    movie.imdb.id <= 0 ||
    !Number.isInteger(movie.year)
  )
    return null;
  const directors = Array.isArray(movie.directors)
    ? movie.directors.map((x) => cleanText(x).toLowerCase()).sort()
    : [];
  if (!directors.length || !cleanText(movie.title)) return null;
  return JSON.stringify([
    movie.imdb.id,
    cleanText(movie.title).toLowerCase(),
    movie.year,
    movie.year_end ?? null,
    movie.type,
    directors,
  ]);
}

export function chooseReview(reviews) {
  // Fecha fiable más reciente; luego voto válido, texto útil e ID como desempate estable.
  return [...reviews].sort((a, b) => {
    const time = (review) =>
      review.date instanceof Date ? review.date.getTime() : -Infinity;
    if (time(a) !== time(b)) return time(a) > time(b) ? -1 : 1;
    return (
      Number(validRating(b.rating)) - Number(validRating(a.rating)) ||
      Number(usefulComment(b.comment)) - Number(usefulComment(a.comment)) ||
      a._id.toString().localeCompare(b._id.toString())
    );
  })[0];
}
