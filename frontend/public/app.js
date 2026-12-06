const $ = (selector) => document.querySelector(selector);
const state = { page: 1, search: "", genre: "", pages: 0 };
let catalogRequest;
let detailRequest;
let activeMovie;
let reviewPage = 1;

async function api(path, signal) {
  const response = await fetch(`/api${path}`, { signal });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "No pudimos cargar los datos.");
  return body;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function poster(movie, lazy = true) {
  const box = element("div", "poster");
  box.append(element("span", "poster-fallback", movie.title?.trim() || "Sin título"));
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
  return value !== null && value !== "" && Number.isFinite(number) && number >= 0 && number <= 10
    ? number.toFixed(1) : null;
}

function renderCard(movie) {
  const button = element("button", "movie-card");
  button.type = "button";
  button.setAttribute("aria-label", `Ver ${movie.title?.trim() || "película"}`);
  const image = poster(movie);
  const score = rating(movie.imdb?.rating);
  if (score) image.append(element("span", "rating", `★ ${score}`));
  button.append(image, element("h3", "", movie.title?.trim() || "Sin título"),
    element("p", "movie-meta", [movie.year, movie.genres?.[0]].filter(Boolean).join(" · ")));
  button.addEventListener("click", () => openMovie(movie._id));
  return button;
}

function updateFilters() {
  $("#busqueda").value = state.search;
  $("#genre").value = state.genre;
  document.querySelectorAll(".chip").forEach(button => {
    const selected = button.dataset.genre === state.genre;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  $("#clear").hidden = !state.search && !state.genre;
}

async function loadCatalog() {
  catalogRequest?.abort();
  const controller = new AbortController();
  catalogRequest = controller;
  updateFilters();
  $("#movies").setAttribute("aria-busy", "true");
  $("#catalog-message").textContent = "";
  $("#previous").disabled = true;
  $("#next").disabled = true;
  $("#page-label").textContent = "Cargando…";
  $("#movies").replaceChildren(...Array.from({ length: 12 }, () => {
    const card = element("div", "skeleton");
    card.setAttribute("aria-hidden", "true");
    card.append(element("div", "poster"), element("div", "skeleton-line"));
    return card;
  }));
  try {
    const params = new URLSearchParams({ page: state.page, limit: 24 });
    if (state.search) params.set("search", state.search);
    if (state.genre) params.set("genre", state.genre);
    const data = await api(`/movies?${params}`, controller.signal);
    state.pages = data.pagination.pages;
    $("#movies").replaceChildren(...data.items.map(renderCard));
    $("#total").textContent = `${data.pagination.total.toLocaleString("es-AR")} películas`;
    $("#results-label").textContent = state.search ? `Resultados para “${state.search}”` : state.genre || "Todas las películas";
    $("#page-label").textContent = state.pages ? `Página ${state.page} de ${state.pages}` : "Sin resultados";
    $("#previous").disabled = state.page <= 1;
    $("#next").disabled = state.page >= state.pages;
    if (!data.items.length) $("#catalog-message").textContent = "No encontramos películas. Probá otro título o cambiá el género.";
  } catch (error) {
    if (error.name === "AbortError") return;
    $("#movies").replaceChildren();
    $("#catalog-message").textContent = `${error.message} Podés volver a intentarlo con Buscar.`;
    $("#page-label").textContent = "";
  } finally {
    if (catalogRequest === controller) $("#movies").setAttribute("aria-busy", "false");
  }
}

async function loadGenres() {
  const names = { Action: "Acción", Adventure: "Aventura", Comedy: "Comedia", Drama: "Drama", Horror: "Terror", "Sci-Fi": "Ciencia ficción", Romance: "Romance", Thriller: "Suspenso" };
  const options = [["", "Todo"], ...Object.entries(names)];
  for (const [value, name] of options) {
    const button = element("button", "chip", name);
    button.type = "button";
    button.dataset.genre = value;
    button.addEventListener("click", () => {
      state.genre = value;
      state.page = 1;
      loadCatalog();
    });
    $("#generos").append(button);
  }
  updateFilters();
  try {
    const data = await api("/genres");
    for (const genre of data.items) {
      const option = element("option", "", names[genre] || genre);
      option.value = genre;
      $("#genre").append(option);
    }
  } catch {
    for (const [value, name] of Object.entries(names)) {
      const option = element("option", "", name);
      option.value = value;
      $("#genre").append(option);
    }
  }
  $("#genre").value = state.genre;
}

async function loadWall() {
  const results = await Promise.allSettled(["matrix", "interstellar", "inception", "blade runner"].map(search =>
    api(`/movies?search=${encodeURIComponent(search)}&limit=3`)));
  const movies = results.filter(result => result.status === "fulfilled").flatMap(result => result.value.items);
  for (const movie of movies.slice(0, 9)) {
    const image = poster(movie, false);
    image.className = "wall-poster";
    $("#poster-wall").append(image);
  }
}

async function openMovie(id) {
  detailRequest?.abort();
  detailRequest = new AbortController();
  const signal = detailRequest.signal;
  activeMovie = id;
  reviewPage = 1;
  $("#detail").replaceChildren(element("div", "detail-content", "Cargando película…"));
  $("#movie-dialog").setAttribute("aria-label", "Detalle de película");
  $("#movie-dialog").removeAttribute("aria-labelledby");
  $("#movie-dialog").showModal();
  try {
    const movie = await api(`/movies/${id}`, signal);
    const content = element("div", "detail-content");
    const top = element("div", "detail-top");
    const copy = element("div");
    const title = element("h2", "", movie.title?.trim() || "Sin título");
    title.id = "detail-title";
    $("#movie-dialog").setAttribute("aria-labelledby", "detail-title");
    $("#movie-dialog").removeAttribute("aria-label");
    const tags = element("div", "detail-tags");
    for (const genre of movie.genres || []) tags.append(element("span", "", genre));
    copy.append(element("p", "eyebrow", "UNA HISTORIA POR DESCUBRIR"), title, tags,
      element("p", "", [movie.year, movie.runtime ? `${movie.runtime} min` : null, rating(movie.imdb?.rating) ? `IMDb ${rating(movie.imdb.rating)}` : null].filter(Boolean).join(" · ")));
    for (const [label, value] of [["Dirección", movie.directors], ["Reparto", movie.cast]]) {
      const line = element("div", "technical");
      line.append(element("strong", "", `${label}: `), document.createTextNode(Array.isArray(value) ? value.join(", ") : value || "Sin información"));
      copy.append(line);
    }
    const synopsis = element("p", "synopsis", movie.fullplot || movie.plot || "Esta película todavía no tiene una sinopsis disponible.");
    copy.append(synopsis);
    top.append(poster(movie, false), copy);
    const reviews = element("section", "reviews-section");
    reviews.id = "reviews";
    content.append(top, reviews, element("div", "paused", "Las nuevas valoraciones y las películas similares estarán disponibles cuando finalice la preparación del catálogo."));
    $("#detail").replaceChildren(content);
    await loadReviews(signal);
  } catch (error) {
    if (error.name !== "AbortError") $("#detail").replaceChildren(element("div", "detail-content", error.message));
  }
}

async function loadReviews(signal) {
  const section = $("#reviews");
  section.replaceChildren(element("p", "", "Cargando reseñas…"));
  try {
    const data = await api(`/movies/${activeMovie}/reviews?page=${reviewPage}&limit=5`, signal);
    section.replaceChildren(element("h3", "", `La comunidad opina · ${data.pagination.total}`));
    if (!data.items.length) section.append(element("p", "", "Todavía no hay reseñas para esta película."));
    for (const review of data.items) {
      const article = element("article", "review");
      const header = element("div", "review-head");
      const number = Number(review.rating);
      const score = review.rating != null && Number.isInteger(number) && number >= 1 && number <= 5 ? `${"★".repeat(number)}${"☆".repeat(5 - number)}` : "Sin calificación";
      header.append(element("strong", "", review.user_name || review.user_id), element("span", "", score));
      article.append(header, element("p", "", review.comment || "Sin comentario."));
      const date = new Date(review.date);
      if (review.date && !Number.isNaN(date.getTime())) article.append(element("time", "", date.toLocaleDateString("es-AR")));
      section.append(article);
    }
    if (data.pagination.pages > 1) {
      const pagination = element("div", "pagination");
      const previous = element("button", "outline", "Anterior");
      const next = element("button", "outline", "Siguiente");
      previous.disabled = reviewPage <= 1;
      next.disabled = reviewPage >= data.pagination.pages;
      previous.addEventListener("click", () => { reviewPage--; loadReviews(signal); });
      next.addEventListener("click", () => { reviewPage++; loadReviews(signal); });
      pagination.append(previous, element("span", "", `${reviewPage} de ${data.pagination.pages}`), next);
      section.append(pagination);
    }
  } catch (error) {
    if (error.name !== "AbortError") section.replaceChildren(element("p", "", error.message));
  }
}

$("#filters").addEventListener("submit", event => {
  event.preventDefault();
  state.search = $("#busqueda").value.trim();
  state.genre = $("#genre").value;
  state.page = 1;
  loadCatalog();
});
$("#genre").addEventListener("change", () => {
  state.genre = $("#genre").value;
  state.page = 1;
  loadCatalog();
});
$("#clear").addEventListener("click", () => { Object.assign(state, { search: "", genre: "", page: 1 }); loadCatalog(); });
for (const [id, direction] of [["previous", -1], ["next", 1]]) {
  $(`#${id}`).addEventListener("click", () => {
    state.page += direction;
    loadCatalog();
    $("#catalogo").scrollIntoView({ behavior: "smooth" });
  });
}
$("#close-dialog").addEventListener("click", () => $("#movie-dialog").close());
$("#movie-dialog").addEventListener("close", () => detailRequest?.abort());
$("#movie-dialog").addEventListener("click", event => {
  if (event.target !== $("#movie-dialog")) return;
  const rect = event.target.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) event.target.close();
});
for (let i = 1; i <= 2000; i++) {
  const value = `usr_${String(i).padStart(4, "0")}`;
  const option = element("option", "", value);
  option.value = value;
  $("#user").append(option);
}
try { $("#user").value = localStorage.getItem("flix-user") || "usr_0001"; } catch { /* El perfil funciona sin almacenamiento local. */ }
$("#user").addEventListener("change", () => {
  try { localStorage.setItem("flix-user", $("#user").value); } catch { /* Preferencia solo de esta sesión. */ }
});
loadGenres();
loadCatalog();
loadWall();
