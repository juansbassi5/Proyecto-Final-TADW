import { initInterfaceLanguage, updateInterfaceLanguage } from "./interface-language.js";
let language = "original";
let renderCard;
const bindings = new WeakMap();
const history = [];
const $ = (selector) => document.querySelector(selector);
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
async function request(path, body) {
  const response = await fetch(`/api/assistant${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(result.error || "La IA no está disponible temporalmente.");
  return result;
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 1500));
async function waitForJob(job, update, alive = () => true) {
  while (alive()) {
    if (job.status === "complete") return job.result;
    if (job.status === "failed") throw new Error(job.error);
    update(job);
    await pause();
    if (!alive()) return null;
    job = await request(`/jobs/${job.jobId}`);
  }
  return null;
}

async function displayTranslation(binding) {
  const { box, text, status, original, descriptor } = binding;
  const generation = ++binding.generation;
  const alive = () =>
    box.isConnected && generation === binding.generation && language === "es";
  text.textContent = original;
  status.textContent = "";
  binding.retry.hidden = true;
  if (language !== "es") return;
  if (binding.translated) {
    text.textContent = binding.translated;
    status.textContent =
      "Traducción al español generada por IA · el original está disponible en el selector de idioma.";
    return;
  }
  status.textContent = "Solicitando traducción… El original sigue visible.";
  try {
    const job = await request("/translations", {
      ...descriptor,
      language: "es",
    });
    if (!alive()) return;
    const result = await waitForJob(
      job,
      (current) => {
        status.textContent =
          current.status === "queued"
            ? "Traducción en cola. El original sigue visible."
            : `Traduciendo con IA${current.progress ? ` · ${current.progress.done}/${current.progress.total} partes` : ""}…`;
      },
      alive,
    );
    if (!result || !alive()) return;
    binding.translated = result.text;
    text.textContent = result.text;
    status.textContent =
      "Traducción al español generada por IA · el original está disponible en el selector de idioma.";
  } catch (error) {
    if (!alive()) return;
    status.textContent = `${error.message} Mostramos el original.`;
    binding.retry.hidden = false;
  }
}

export function translatedText(original, descriptor, className = "") {
  const box = element("div", "translated-content");
  const text = element("p", className, original);
  const status = element("p", "translation-status");
  status.setAttribute("role", "status");
  const retry = element("button", "text-button", "Reintentar traducción");
  retry.type = "button";
  retry.hidden = true;
  box.append(text, status, retry);
  const binding = {
    box,
    text,
    status,
    retry,
    original,
    descriptor,
    generation: 0,
  };
  retry.addEventListener("click", () => displayTranslation(binding));
  bindings.set(box, binding);
  // Iniciar cuando el llamador haya agregado el nodo a la ficha.
  queueMicrotask(() => {
    if (box.isConnected) displayTranslation(binding);
  });
  return box;
}

async function aiStatus() {
  try {
    const state = await request("/status");
    $("#assistant-status").textContent = state.ready
      ? "Gemini está disponible."
      : state.phase === "cleaning"
        ? "La IA estará disponible después de la limpieza inicial. Podés seguir explorando."
        : "Conectando con Gemini…";
  } catch {
    $("#assistant-status").textContent =
      "La IA no está disponible temporalmente. El catálogo sigue abierto.";
  }
}

function changeLanguage(value) {
  language = value;
  updateInterfaceLanguage(value);
  try {
    localStorage.setItem("flix-language", language);
  } catch {}
  document.querySelectorAll(".content-language-select").forEach((select) => {
    select.value = language;
  });
  for (const box of document.querySelectorAll(".translated-content")) {
    const binding = bindings.get(box);
    if (binding) displayTranslation(binding);
  }
}

export function languageControl() {
  const label = element(
    "label",
    "language-control detail-language",
    "Idioma del catálogo",
  );
  const select = element("select", "content-language-select");
  select.setAttribute("aria-label", "Idioma del contenido de esta ficha");
  for (const [value, name] of [
    ["original", "Original"],
    ["es", "Español (IA)"],
  ]) {
    const option = element("option", "", name);
    option.value = value;
    select.append(option);
  }
  select.value = language;
  select.addEventListener("change", () => changeLanguage(select.value));
  label.append(select);
  return label;
}

export function initAssistant(cardRenderer) {
  renderCard = cardRenderer;
  try {
    language =
      localStorage.getItem("flix-language") === "es" ? "es" : "original";
  } catch {}
  initInterfaceLanguage(language);
  $("#retry-titles").addEventListener("click", () => updateInterfaceLanguage(language));
  $("#content-language").value = language;
  $("#content-language").classList.add("content-language-select");
  $("#content-language").addEventListener("change", () =>
    changeLanguage($("#content-language").value),
  );
  const dialog = $("#chat-dialog");
  $("#open-chat").addEventListener("click", () => {
    dialog.showModal();
    aiStatus();
    $("#chat-question").focus();
  });
  $("#close-chat").addEventListener("click", () => dialog.close());
  $("#chat-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const question = $("#chat-question").value.trim();
    if (question.length < 3 || $("#chat-send").disabled) return;
    const log = $("#chat-log");
    log.append(element("p", "chat-turn chat-user", question));
    const reply = element("article", "chat-turn chat-assistant");
    const answer = element("p", "", "Consultando el catálogo…");
    reply.append(answer);
    log.append(reply);
    log.scrollTop = log.scrollHeight;
    $("#chat-send").disabled = true;
    $("#chat-question").value = "";
    try {
      const job = await request("/chat", {
        question,
        history: history.slice(-6),
      });
      const result = await waitForJob(job, (current) => {
        answer.textContent =
          current.status === "queued"
            ? "Tu consulta está en cola…"
            : "La IA está leyendo las películas del catálogo y preparando la respuesta…";
      });
      answer.replaceChildren();
      const spanish = element("span", "chat-spanish");
      const english = element("span", "chat-english", result.answerEnglish);
      const titles = result.movies.map(movie => movie.title).filter(Boolean)
        .sort((a, b) => b.length - a.length);
      let remaining = result.answer;
      while (remaining) {
        const matches = titles.map(title => ({ title, at: remaining.indexOf(title) }))
          .filter(match => match.at >= 0).sort((a, b) => a.at - b.at);
        if (!matches.length) { spanish.append(remaining); break; }
        const { title, at } = matches[0];
        const label = element("span", "", title);
        label.dataset.movieTitle = title;
        spanish.append(remaining.slice(0, at), label);
        remaining = remaining.slice(at + title.length);
      }
      answer.append(spanish, english);
      if (
        result.commonFacts &&
        (result.commonFacts.directors.length ||
          result.commonFacts.genres.length)
      ) {
        const facts = [
          result.commonFacts.directors.length
            ? `Dirección: ${result.commonFacts.directors.join(", ")}`
            : "",
          result.commonFacts.genres.length
            ? `Géneros: ${result.commonFacts.genres.join(", ")}`
            : "",
        ]
          .filter(Boolean)
          .join(" · ");
        reply.append(
          element(
            "p",
            "translation-status",
            `Coincidencias verificadas en el catálogo: ${facts}`,
          ),
        );
      }
      if (result.movies?.length) {
        const cards = element("div", "chat-movies");
        for (const movie of result.movies) {
          const card = renderCard(movie);
          card.addEventListener("click", () => dialog.close(), {
            once: true,
            capture: true,
          });
          cards.append(card);
        }
        reply.append(cards);
      }
      reply.append(
        element(
          "p",
          "translation-status",
          result.generated
            ? "Respuesta generada por IA con datos del catálogo. Puede contener errores."
            : result.movies.length
              ? "Respuesta verificada con datos del catálogo."
              : "No se encontraron coincidencias en el catálogo.",
        ),
      );
      history.push(
        { role: "user", text: question, movieIds: [] },
        {
          role: "assistant",
          text: result.answer,
          movieIds: result.movies.map((movie) => movie._id),
        },
      );
      if (history.length > 6) history.splice(0, history.length - 6);
    } catch (error) {
      answer.textContent = `${error.message} Podés volver a enviar tu consulta.`;
      $("#chat-question").value = question;
    } finally {
      $("#chat-send").disabled = false;
      log.scrollTop = log.scrollHeight;
    }
  });
}
