import {
  initAssistant,
  translatedText,
  languageControl,
} from "./assistant-ui.js";

const $ = (selector) => document.querySelector(selector);
let detailRequest;
let activeMovie;
let reviewPage = 1;
let reviewRequestVersion = 0;
let recommendationsReady = false;
let recommendationRequest;
let reviewFormRequest;
const submissions = new Map();

async function api(path, signal) {
  const response = await fetch(`/api${path}`, {
    signal: signal || AbortSignal.timeout(10000),
  });
  const body = await response.json();
  if (!response.ok)
    throw new Error(body.error || "No pudimos cargar los datos.");
  return body;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function movieTitle(tag, className, original) {
  const node = element(tag, className, original || "Sin título");
  if (original) node.dataset.movieTitle = original;
  return node;
}

function poster(movie, lazy = true) {
  const box = element("div", "poster");
  box.append(
    movieTitle("span", "poster-fallback", movie.title?.trim()),
  );
  if (typeof movie.poster === "string" && /^https?:\/\//i.test(movie.poster)) {
    const img = element("img");
    img.alt = "";
    img.loading = lazy ? "lazy" : "eager";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => img.remove(), { once: true });
    img.src = movie.poster;
    box.append(img);
  }
  return box;
}

function rating(value) {
  const number = Number(value);
  return value !== null &&
    value !== "" &&
    Number.isFinite(number) &&
    number >= 0 &&
    number <= 10
    ? number.toFixed(1)
    : null;
}

function genreLabel(genre) {
  const label = element("span", "", genre);
  label.dataset.genre = genre;
  return label;
}

function renderCard(movie) {
  const button = element("button", "movie-card");
  button.type = "button";

  const image = poster(movie);
  image.setAttribute("aria-hidden", "true");
  const score = rating(movie.imdb?.rating);
  if (score) image.append(element("span", "rating", `★ ${score}`));
  const meta = element("p", "movie-meta", movie.year ?? "");
  if (movie.genres?.[0]) {
    if (movie.year) meta.append(" · ");
    meta.append(genreLabel(movie.genres[0]));
  }
  button.append(
    image,
    movieTitle("h3", "", movie.title?.trim()),
    meta,
  );
  button.addEventListener("click", () => openMovie(movie._id));
  if (movie.reason) {
    const reason = element("p", "recommendation-reason");
    for (const part of movie.reason.split(/(«[^»]+»)/)) {
      if (part.startsWith("«") && part.endsWith("»"))
        reason.append("«", movieTitle("span", "", part.slice(1, -1)), "»");
      else if (part.startsWith("Géneros en común: ")) {
        reason.append("Géneros en común: ");
        part.slice("Géneros en común: ".length).split(", ").forEach((genre, i) => {
          if (i) reason.append(", ");
          reason.append(genreLabel(genre));
        });
      } else reason.append(part);
    }
    button.append(reason);
  }
  return button;
}

async function loadWall() {
  const results = await Promise.allSettled(
    ["matrix", "interstellar", "inception", "blade runner"].map((search) =>
      api(`/movies?search=${encodeURIComponent(search)}&limit=3`),
    ),
  );
  const movies = results
    .filter((result) => result.status === "fulfilled")
    .flatMap((result) => result.value.items);
  for (const movie of movies.slice(0, 9)) {
    const image = poster(movie, false);
    image.className = "wall-poster";
    $("#poster-wall").append(image);
  }
}

export async function openMovie(id) {
  detailRequest?.abort();
  detailRequest = new AbortController();
  const signal = detailRequest.signal;
  activeMovie = id;
  reviewPage = 1;
  $("#detail").replaceChildren(
    element("div", "detail-content", "Cargando película…"),
  );
  $("#movie-dialog").setAttribute("aria-label", "Detalle de película");
  $("#movie-dialog").removeAttribute("aria-labelledby");
  $("#movie-dialog").showModal();
  try {
    const movie = await api(`/movies/${id}`, signal);
    const content = element("div", "detail-content");
    const top = element("div", "detail-top");
    const copy = element("div");
    const title = movieTitle("h2", "", movie.title?.trim());
    title.id = "detail-title";
    $("#movie-dialog").setAttribute("aria-labelledby", "detail-title");
    $("#movie-dialog").removeAttribute("aria-label");
    const tags = element("div", "detail-tags");
    for (const genre of movie.genres || [])
      tags.append(genreLabel(genre));
    copy.append(
      element("p", "eyebrow", "UNA HISTORIA POR DESCUBRIR"),
      title,
      tags,
      element(
        "p",
        "",
        [
          movie.year,
          movie.runtime ? `${movie.runtime} min` : null,
          rating(movie.imdb?.rating)
            ? `IMDb ${rating(movie.imdb.rating)}`
            : null,
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    for (const [label, value] of [
      ["Dirección", movie.directors],
      ["Reparto", movie.cast],
    ]) {
      const line = element("div", "technical");
      line.append(
        element("strong", "", `${label}: `),
        document.createTextNode(
          Array.isArray(value) ? value.join(", ") : value || "Sin información",
        ),
      );
      copy.append(line);
    }
    copy.append(languageControl());
    const synopsisField = movie.fullplot ? "fullplot" : "plot";
    const synopsisSource = movie[synopsisField];
    const synopsis = synopsisSource
      ? translatedText(
          synopsisSource,
          { collection: "movies", id, field: synopsisField },
          "synopsis",
        )
      : element(
          "p",
          "synopsis",
          "Esta película todavía no tiene una sinopsis disponible.",
        );
    copy.append(synopsis);
    top.append(poster(movie, false), copy);
    const reviews = element("section", "reviews-section");
    reviews.id = "reviews";
    const similars = element("section", "similar-section");
    similars.id = "similar";
    const formSection = element("section", "review-form-section");
    formSection.id = "review-form-section";
    content.append(top, formSection, similars, reviews);
    $("#detail").replaceChildren(content);
    loadSimilar(id, signal);
    renderReviewForm();
    await loadReviews(signal);
  } catch (error) {
    if (error.name !== "AbortError")
      $("#detail").replaceChildren(
        element("div", "detail-content", error.message),
      );
  }
}

async function loadReviews(signal) {
  const section = $("#reviews");
  if (!section) return;
  const requestVersion = ++reviewRequestVersion;
  section.replaceChildren(element("p", "", "Cargando reseñas…"));
  try {
    const data = await api(
      `/movies/${activeMovie}/reviews?page=${reviewPage}&limit=5`,
      signal,
    );
    if (requestVersion !== reviewRequestVersion || !section.isConnected) return;
    section.replaceChildren(
      element("h3", "", `La comunidad opina · ${data.pagination.total}`),
    );
    if (!data.items.length)
      section.append(
        element("p", "", "Todavía no hay reseñas para esta película."),
      );
    for (const review of data.items) {
      const article = element("article", "review");
      const header = element("div", "review-head");
      const number = Number(review.rating);
      const score =
        review.rating != null &&
        Number.isInteger(number) &&
        number >= 1 &&
        number <= 5
          ? `${"★".repeat(number)}${"☆".repeat(5 - number)}`
          : "Sin calificación";
      header.append(
        element("strong", "", review.user_name || review.user_id),
        element(
          "span",
          "",
          score +
            (review.rating_status === "imputed_llm"
              ? " · estimada por IA"
              : ""),
        ),
      );
      article.append(
        header,
        review.comment
          ? translatedText(review.comment, {
              collection: "reviews",
              id: review._id,
              field: "comment",
            })
          : element("p", "", "Sin comentario."),
      );
      const date = new Date(review.date);
      if (review.date && !Number.isNaN(date.getTime()))
        article.append(element("time", "", date.toLocaleDateString("es-AR")));
      section.append(article);
    }
    if (data.pagination.pages > 1) {
      const pagination = element("div", "pagination");
      const previous = element("button", "outline", "Anterior");
      const next = element("button", "outline", "Siguiente");
      previous.disabled = reviewPage <= 1;
      next.disabled = reviewPage >= data.pagination.pages;
      previous.addEventListener("click", () => {
        reviewPage--;
        loadReviews(signal);
      });
      next.addEventListener("click", () => {
        reviewPage++;
        loadReviews(signal);
      });
      pagination.append(
        previous,
        element("span", "", `${reviewPage} de ${data.pagination.pages}`),
        next,
      );
      section.append(pagination);
    }
  } catch (error) {
    if (
      error.name !== "AbortError" &&
      requestVersion === reviewRequestVersion &&
      section.isConnected
    )
      section.replaceChildren(element("p", "", error.message));
  }
}

$("#close-dialog").addEventListener("click", () => $("#movie-dialog").close());
$("#movie-dialog").addEventListener("close", () => {
  detailRequest?.abort();
  reviewFormRequest?.abort();
});
$("#movie-dialog").addEventListener("click", (event) => {
  if (event.target !== $("#movie-dialog")) return;
  const rect = event.target.getBoundingClientRect();
  if (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
    event.target.close();
});
for (let i = 1; i <= 2000; i++) {
  const value = `usr_${String(i).padStart(4, "0")}`;
  const option = element("option", "", value);
  option.value = value;
  $("#user").append(option);
}
try {
  $("#user").value = localStorage.getItem("flix-user") || "usr_0001";
} catch {
  /* El perfil funciona sin almacenamiento local. */
}
$("#user").addEventListener("change", () => {
  try {
    localStorage.setItem("flix-user", $("#user").value);
  } catch {
    /* Preferencia solo de esta sesión. */
  }
  loadRecommendations();
  loadSentReviews();
  if ($("#movie-dialog").open) renderReviewForm();
});
if (!$("#user").value) $("#user").value = "usr_0001";

function markCatalogSection() {
  const links = document.querySelectorAll(".catalog-header nav a");
  const active = Array.from(links).find(link => link.hash === location.hash) || links[0];
  for (const link of links) {
    link.classList.toggle("nav-active", link === active);
    if (link === active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("hashchange", markCatalogSection);
markCatalogSection();

let sentRequest;
let sentPage = 1;

async function loadSentReviews(page = 1) {
  sentRequest?.abort();
  const controller = new AbortController();
  sentRequest = controller;
  const user = $("#user").value;
  $("#sent-profile").textContent = user;
  $("#sent-list").replaceChildren();
  $("#sent-pages").hidden = true;
  $("#sent-retry").hidden = true;
  $("#sent-status").textContent = "Cargando…";
  try {
    const data = await api(`/users/${user}/sent-reviews?page=${page}&limit=10`, controller.signal);
    if (controller.signal.aborted) return;
    sentPage = page;
    $("#sent-status").textContent = data.items.length ? "" : "Todavía no enviaste reseñas con este perfil.";
    for (const review of data.items) {
      const row = element("article", "sent-review");
      const title = review.title ? movieTitle("button", "text-button", review.title) : element("strong", "", "Película no disponible");
      if (review.title) title.addEventListener("click", () => openMovie(review.movieId));
      const date = element("time", "", new Date(review.date).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" }));
      date.dateTime = review.date;
      const meta = element("div", "sent-meta");
      meta.append(element("span", "", `★ ${review.rating}/5`), date);
      const comment = element("p", "sent-comment", review.comment);
      row.append(title, meta, comment);
      $("#sent-list").append(row);
    }
    $("#sent-pages").hidden = data.pagination.pages <= 1;
    $("#sent-page").textContent = `Página ${page} de ${data.pagination.pages}`;
    $("#sent-prev").disabled = page <= 1;
    $("#sent-next").disabled = page >= data.pagination.pages;
  } catch {
    if (controller.signal.aborted) return;
    sentPage = page;
    $("#sent-status").textContent = "No se pudieron cargar tus reseñas.";
    $("#sent-retry").hidden = false;
  }
}
$("#sent-prev").addEventListener("click", () => loadSentReviews(sentPage - 1));
$("#sent-next").addEventListener("click", () => loadSentReviews(sentPage + 1));
$("#sent-retry").addEventListener("click", () => loadSentReviews(sentPage));
$('a[href="#resenas-enviadas"]').addEventListener("click", () => loadSentReviews());
loadSentReviews();

async function loadRecommendations() {
  recommendationRequest?.abort();
  const controller = new AbortController();
  recommendationRequest = controller;
  $("#recommendations").replaceChildren();
  $("#recommendations").setAttribute("aria-busy", String(recommendationsReady));
  if (!recommendationsReady) return;
  const user = $("#user").value;
  $("#recommendations-message").textContent =
    `Buscando historias para ${user}…`;
  try {
    const data = await api(
      `/users/${user}/recommendations?limit=12`,
      controller.signal,
    );
    $("#recommendations").replaceChildren(...data.items.map(renderCard));
    $("#recommendations-message").textContent =
      data.mode === "personalized"
        ? `Para ${user}, a partir de ${data.historyCount} películas reseñadas.`
        : `Para ${user}: una selección por valoración de IMDb mientras conocemos tus gustos.`;
  } catch (error) {
    if (error.name !== "AbortError")
      $("#recommendations-message").textContent =
        `${error.message} Probá con Actualizar.`;
  } finally {
    if (recommendationRequest === controller)
      $("#recommendations").setAttribute("aria-busy", "false");
  }
}

async function loadSimilar(id, signal) {
  const section = $("#similar");
  if (!section) return;
  section.replaceChildren(element("h3", "", "Películas similares"));
  if (!recommendationsReady) {
    section.append(
      element(
        "p",
        "recommendations-message",
        "Estarán disponibles cuando termine la preparación del recomendador.",
      ),
    );
    return;
  }
  const message = element(
    "p",
    "recommendations-message",
    "Buscando películas similares…",
  );
  section.append(message);
  try {
    const data = await api(`/movies/${id}/similar?limit=6`, signal);
    if (activeMovie !== id || !section.isConnected) return;
    message.textContent = data.items.length
      ? "Historias con géneros, dirección, reparto o sinopsis afines."
      : "No encontramos suficientes coincidencias para esta película.";
    const grid = element("div", "movie-grid");
    grid.append(...data.items.map(renderCard));
    section.append(grid);
  } catch (error) {
    if (error.name !== "AbortError") message.textContent = error.message;
  }
}

async function loadPreparation() {
  try {
    const data = await api("/status", AbortSignal.timeout(4000));
    const wasReady = recommendationsReady;
    recommendationsReady = data.ready === true;
    $("#refresh-recommendations").disabled = !recommendationsReady;
    const formFields = $("#review-fields");
    if (formFields)
      formFields.disabled =
        !recommendationsReady ||
        Boolean(submissions.get(`${activeMovie}:${$("#user").value}`)?.busy);
    if (recommendationsReady) {
      $("#preparation-title").textContent =
        "Tus recomendaciones ya están listas";
      $("#preparation-message").textContent =
        "Elegí un perfil para descubrir películas según su historial y explorá historias similares en cada ficha.";
      $("#preparation-label").textContent = "DISPONIBLE";
      if (!wasReady) {
        loadRecommendations();
        if ($("#movie-dialog").open)
          loadSimilar(activeMovie, detailRequest?.signal);
      }
    } else {
      const labels = {
        failed: "La preparación del catálogo falló",
        cleaning: "Estamos preparando los datos del catálogo",
        indexing: "Estamos buscando películas similares",
        profiles: "Estamos preparando las recomendaciones personales",
        loading: "Estamos cargando las recomendaciones",
        retrying: "Estamos recuperando el recomendador",
        unavailable: "Las recomendaciones no están disponibles temporalmente",
      };
      const message = labels[data.phase] || "Estamos iniciando el recomendador";
      const failed = data.phase === "failed";
      $("#preparation-title").textContent = message;
      // Un agente detenido no debe verse como una espera indefinida: se muestra su error.
      $("#preparation-message").textContent = failed
        ? `${data.error || "Error sin detalle."} Si no se recupera sola, revisá la clave o la cuota de Gemini y volvé a ejecutar docker compose up.`
        : "Mientras tanto, podés explorar el catálogo y leer las reseñas. Las recomendaciones se habilitarán automáticamente.";
      $("#preparation-label").textContent = failed
        ? "ERROR"
        : typeof data.progress === "number" ? `${data.progress}%` : "PREPARANDO";
      $("#recommendations-message").textContent = `${message}…`;
      loadRecommendations();
      if (wasReady && $("#movie-dialog").open)
        loadSimilar(activeMovie, detailRequest?.signal);
    }
  } catch {
    recommendationsReady = false;
    $("#refresh-recommendations").disabled = true;
    if ($("#review-fields")) $("#review-fields").disabled = true;
    $("#preparation-label").textContent = "SIN CONEXIÓN";
    $("#preparation-title").textContent =
      "No pudimos comprobar el estado de las recomendaciones";
  }
}

$("#refresh-recommendations").addEventListener("click", loadRecommendations);
loadPreparation();
setInterval(() => {
  if (!document.hidden) loadPreparation();
}, 5000);
initAssistant(renderCard);
loadWall();

async function renderReviewForm() {
  reviewFormRequest?.abort();
  reviewFormRequest = new AbortController();
  const signal = reviewFormRequest.signal;
  const section = $("#review-form-section");
  if (!section) return;
  const movieId = activeMovie;
  const userId = $("#user").value;
  const key = `${movieId}:${userId}`;
  section.replaceChildren(element("h3", "", "Tu opinión también cuenta"));
  section.append(
    element(
      "p",
      "recommendations-message",
      `Publicás como ${userId}. Si ya valoraste esta película, se actualizará tu reseña.`,
    ),
  );
  const form = element("form", "review-form");
  const fields = element("fieldset");
  fields.id = "review-fields";
  fields.disabled = !recommendationsReady;
  const legend = element("legend", "sr-only", "Puntuación y comentario");
  const scoreLabel = element("label", "", "Tu puntuación");
  const select = element("select");
  select.name = "rating";
  select.required = true;
  const blank = element("option", "", "Elegí de 1 a 5 estrellas");
  blank.value = "";
  select.append(blank);
  for (let n = 1; n <= 5; n++) {
    const option = element("option", "", `${"★".repeat(n)} · ${n} de 5`);
    option.value = String(n);
    select.append(option);
  }
  select.id = "review-rating";
  scoreLabel.htmlFor = select.id;
  scoreLabel.append(select);
  const commentLabel = element("label", "", "Tu reseña");
  const textarea = element("textarea");
  textarea.name = "comment";
  textarea.required = true;
  textarea.minLength = 3;
  textarea.maxLength = 4000;
  textarea.rows = 4;
  textarea.placeholder = "¿Qué te pareció la película?";
  textarea.id = "review-comment";
  commentLabel.htmlFor = textarea.id;
  commentLabel.append(textarea);
  const submit = element("button", "primary", "Publicar valoración y reseña");
  submit.type = "submit";
  const message = element("p", "submission-message");
  message.setAttribute("role", "status");
  message.textContent = recommendationsReady
    ? "La valoración y la reseña se envían juntas."
    : "Podrás valorar cuando termine la preparación del catálogo.";
  fields.append(legend, scoreLabel, commentLabel, submit);
  form.append(fields, message);
  section.append(form);
  let savedReview;
  function unchanged() {
    return savedReview?.rating === Number(select.value) && savedReview.comment === textarea.value.trim();
  }
  let edited = false;
  form.addEventListener("input", () => {
    edited = true;
    submit.disabled = unchanged();
  });
  let submission = submissions.get(key);
  if (submission) {
    select.value = String(submission.rating);
    textarea.value = submission.comment;
    if (submission.persisted) savedReview = submission;
    submit.disabled = unchanged();
    fields.disabled = submission.busy || !recommendationsReady;
    message.textContent = submission.message;
  } else {
    (async () => {
      try {
        const data = await api(
          `/movies/${movieId}/my-review?userId=${userId}`,
          signal,
        );
        if (data.review?.rating_status === "user_submitted") savedReview = data.review;
        if (data.review && !edited) {
          select.value = String(data.review.rating || "");
          textarea.value = data.review.comment || "";
          if (data.review.rating_status === "imputed_llm")
            message.textContent =
              "Tu nota anterior fue estimada por IA. Podés reemplazarla por tu valoración.";
        }
        submit.disabled = unchanged();
      } catch (error) {
        if (error.name !== "AbortError")
          message.textContent =
            "No pudimos recuperar tu valoración anterior. Podés enviar una para este perfil.";
      }
    })();
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!recommendationsReady || submissions.get(key)?.busy || unchanged()) return;
    const rating = Number(select.value),
      comment = textarea.value.trim();
    const previous = submissions.get(key);
    // Conservar el ID si la respuesta anterior se perdió antes de confirmar el envío.
    submission = {
      requestId:
        previous &&
        !previous.persisted &&
        previous.rating === rating &&
        previous.comment === comment
          ? previous.requestId
          : crypto.randomUUID(),
      rating,
      comment,
      busy: true,
      message: "Enviando valoración…",
    };
    submissions.set(key, submission);
    fields.disabled = true;
    message.textContent = submission.message;
    try {
      const response = await fetch(`/api/movies/${movieId}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: submission.requestId,
          userId,
          rating,
          comment,
        }),
        signal: AbortSignal.timeout(10000),
      });
      const body = await response.json();
      if (!response.ok)
        throw new Error(body.error || "No pudimos enviar tu valoración.");
      submission.message =
        "Recibida. Está en cola para guardarse; podés seguir explorando.";
      message.textContent = submission.message;
      for (let attempt = 0; attempt < 30; attempt++) {
        const receipt = await api(`/interactions/${submission.requestId}`);
        if (receipt.status === "rejected")
          throw new Error("La valoración fue rechazada. Revisá los datos.");
        if (receipt.status === "persisted") {
          submission.persisted = true;
          savedReview = submission;
          submit.disabled = unchanged();
          submission.message =
            "Tu valoración y reseña ya están guardadas. Estamos actualizando tus recomendaciones.";
          message.textContent = submission.message;
          if (activeMovie === movieId && $("#movie-dialog").open) {
            reviewPage = 1;
            loadReviews(detailRequest?.signal);
          }
          if ($("#user").value === userId) {
            loadSentReviews();
            loadRecommendations();
            setTimeout(() => {
              if ($("#user").value === userId) loadRecommendations();
            }, 2000);
          }
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      submission.message =
        "Sigue en cola. Podés reintentar el mismo envío sin duplicar tu voto.";
      message.textContent = submission.message;
    } catch (error) {
      submission.message = `${error.message} Podés reintentar; conservamos el identificador del envío.`;
      message.textContent = submission.message;
    } finally {
      submission.busy = false;
      fields.disabled = !recommendationsReady;
      submit.textContent = submission.persisted
        ? "Actualizar valoración y reseña"
        : "Reintentar valoración y reseña";
    }
  });
}
