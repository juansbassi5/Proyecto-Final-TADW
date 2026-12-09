import { initInterfaceLanguage, updateInterfaceLanguage } from "./interface-language.js";
const auditLanguage = document.querySelector("#audit-language");
try { auditLanguage.value = localStorage.getItem("flix-language") === "es" ? "es" : "original"; } catch {}
initInterfaceLanguage(auditLanguage.value);
auditLanguage.addEventListener("change", () => {
  try { localStorage.setItem("flix-language", auditLanguage.value); } catch {}
  updateInterfaceLanguage(auditLanguage.value);
});
const $ = (selector) => document.querySelector(selector);
const names = {
  movie_date: "Fechas de películas",
  movie_duplicate: "Películas deduplicadas",
  movie_duplicate_incomplete: "Duplicados incompletos fusionados",
  movie_duplicate_year: "Rangos completados al fusionar",
  movie_genres: "Géneros normalizados",
  movie_imdb_rating: "Ratings IMDb normalizados",
  movie_imdb_votes: "Votos IMDb normalizados",
  movie_runtime: "Duraciones normalizadas",
  movie_title: "Títulos sin espacios sobrantes",
  movie_year: "Años y rangos normalizados",
  review_date: "Fechas de reseñas",
  review_date_status: "Fechas inciertas clasificadas",
  review_duplicate_vote: "Votos repetidos resueltos",
  review_movie_redirect: "Referencias reasignadas",
  review_orphan: "Reseñas huérfanas retiradas",
  review_rating: "Ratings de reseñas normalizados",
  review_rating_status: "Ratings pendientes clasificados",
  review_spam: "Textos basura retirados",
  review_spam_status: "Comentarios clasificados como spam",
  review_rating_llm: "Ratings inferidos por LLM",
};
const format = (value) => Number(value || 0).toLocaleString("es-AR");
const date = (value) =>
  value
    ? new Date(value).toLocaleString("es-AR", {
        timeZone: "America/Argentina/Buenos_Aires",
        hour12: false,
      })
    : "Sin fecha";
const state = { page: 1, pages: 0, findingsPage: 1, findingsPages: 0 };
let recordRequest;
let summaryBusy = false;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function get(path, signal) {
  const response = await fetch(`/api/audit${path}`, {
    signal,
    cache: "no-store",
  });
  const body = await response.json();
  if (!response.ok)
    throw new Error(body.error || "No se pudo consultar la auditoría.");
  return body;
}

function metricCard(metric) {
  const button = el("button", "metric");
  button.type = "button";
  button.append(el("span", "metric-title", names[metric.rule] || metric.rule));
  const values = el("span", "metric-values");
  values.append(
    el("span", "", `${format(metric.detected)} registradas`),
    el("span", "", `${format(metric.applied)} aplicadas`),
  );
  button.append(values);
  if (metric.pending)
    button.append(
      el(
        "span",
        "metric-pending",
        `${format(metric.pending)} escrituras pendientes`,
      ),
    );
  button.setAttribute(
    "aria-label",
    `Inspeccionar ${names[metric.rule] || metric.rule}`,
  );
  button.addEventListener("click", () => {
    $("#rule").value = metric.rule;
    $("#collection").value = "";
    $("#status").value = "";
    $("#document-id").value = "";
    state.page = 1;
    loadRecords();
    $("#registros").scrollIntoView({ behavior: "smooth" });
  });
  return button;
}

async function loadSummary() {
  if (summaryBusy) return;
  summaryBusy = true;
  try {
    const data = await get("/summary");
    $("#audit-error").textContent = "";
    const totals = data.totals;
    $("#stats").replaceChildren(
      ...[
        [totals.applied, "Operaciones aplicadas"],
        [totals.affectedDocuments, "Documentos únicos intervenidos"],
        [totals.inferred, "Ratings inferidos por LLM"],
        [totals.remaining, "Ratings pendientes de LLM"],
      ].map(([value, label]) => {
        const card = el("div", "stat");
        card.append(el("strong", "", format(value)), el("span", "", label));
        return card;
      }),
    );
    $("#catalog-counts").textContent =
      `Catálogo actual: ${format(data.current.movies)} películas · ${format(data.current.reviews)} reseñas. Semilla: ${format(data.seed?.movies)} / ${format(data.seed?.reviews)}.`;
    $("#updated").textContent =
      `Actualizado: ${date(data.updatedAt)} · hora argentina · cada 10 s`;
    const stages = new Map(data.stages.map((stage) => [stage._id, stage]));
    $("#stages").replaceChildren(
      ...[
        ["deterministic_cleanup", "Limpieza determinística"],
        ["semantic_cleanup", "Inferencia semántica"],
      ].map(([id, title]) => {
        const stage = stages.get(id);
        const labels = {
          running: "En curso",
          complete: "Completada",
          failed: "Requiere atención",
          interrupted: "Interrumpida",
        };
        const card = el("div", "stage-card");
        const head = el("div", "stage-title");
        head.append(
          el("strong", "", title),
          el("span", "stage-badge", labels[stage?.status] || "Pendiente"),
        );
        card.append(head);
        const detail =
          id === "semantic_cleanup"
            ? `${stage?.model || "Modelo aún no iniciado"} · ${format(totals.inferred)} inferencias · ${format(totals.remaining)} pendientes. Las notas son estimaciones.`
            : `${format(totals.identityConflicts)} grupos de identidad conservados para revisión. Los casos ambiguos no se borran automáticamente.`;
        card.append(el("p", "", detail));
        if (stage?.status === "failed")
          card.append(
            el(
              "p",
              "stage-error",
              stage.error || "Consultá los logs del agente.",
            ),
          );
        return card;
      }),
    );
    $("#metrics").replaceChildren(...data.metrics.map(metricCard));
    if (!data.metrics.length)
      $("#metrics").append(
        el("p", "explanation", "Todavía no hay operaciones registradas."),
      );
    const selected = $("#rule").value;
    const option = el("option", "", "Todas las reglas");
    option.value = "";
    $("#rule").replaceChildren(
      option,
      ...data.metrics.map((metric) => {
        const item = el("option", "", names[metric.rule] || metric.rule);
        item.value = metric.rule;
        return item;
      }),
    );
    $("#rule").value = selected;
  } catch (error) {
    $("#audit-error").textContent =
      `No se pudo actualizar el resumen: ${error.message} Los datos anteriores pueden estar desactualizados.`;
  } finally {
    summaryBusy = false;
  }
}

function valuePanel(label, value, after, missing = false) {
  const box = el("div", `value-panel${after ? " after" : ""}`);
  box.append(
    el("span", "value-label", label),
    el(
      "pre",
      "",
      missing ? "Campo inexistente" : JSON.stringify(value ?? null, null, 2),
    ),
  );
  return box;
}

function recordView(record) {
  const details = el("details", "audit-record");
  const summary = el("summary");
  const copy = el("span");
  copy.append(
    el(
      "span",
      "record-title",
      record.context?.title ||
        (record.collection === "movies" ? "Película archivada" : "Reseña"),
    ),
    el(
      "span",
      "record-subtitle",
      `${record.collection} · ${record.documentId} · ${record.field || "documento completo"}`,
    ),
  );
  summary.append(
    el("span", "record-tag", names[record.rule] || record.rule),
    copy,
    el(
      "span",
      `record-status ${record.status}`,
      record.status === "applied" ? "Aplicado" : "Escritura pendiente",
    ),
  );
  const body = el("div", "record-body");
  body.append(
    el("p", "record-reason", record.reason || "Sin motivo registrado."),
  );
  const compare = el("div", "comparison");
  compare.append(
    valuePanel("ANTES", record.before, false, record.beforeExists === false),
    valuePanel(
      record.operation === "delete"
        ? "DESPUÉS · DOCUMENTO RETIRADO"
        : "DESPUÉS",
      record.after,
      true,
    ),
  );
  body.append(compare);
  if (record.context?.comment) {
    const evidence = el("div", "record-evidence");
    evidence.append(
      el("p", "eyebrow", "TEXTO DE LA RESEÑA"),
      el("p", "", record.context.comment),
    );
    body.append(evidence);
  }
  if (record.llm) {
    const evidence = el("div", "record-evidence");
    evidence.append(
      el("p", "eyebrow", "INFERENCIA DEL MODELO · NO ES UN VOTO ORIGINAL"),
      el(
        "p",
        "",
        `${record.llm.model} · Prompt v${record.llm.promptVersion}. ${record.llm.reason}`,
      ),
    );
    body.append(evidence);
  }
  const metadata = el("div", "record-metadata");
  for (const text of [
    `Registrado: ${date(record.createdAt)}`,
    `Aplicado: ${record.appliedAt ? date(record.appliedAt) : "Pendiente"}`,
    `Auditoría: ${record._id}`,
    `Regla: ${record.rule}`,
    ...(record.canonicalId
      ? [`Registro conservado: ${record.canonicalId}`]
      : []),
    ...(record.llm
      ? [
          `Digest del modelo: ${record.llm.digest}`,
          `Hash del texto: ${record.llm.textHash}`,
        ]
      : []),
  ])
    metadata.append(el("span", "", text));
  body.append(metadata);
  details.append(summary, body);
  return details;
}

async function loadRecords() {
  recordRequest?.abort();
  recordRequest = new AbortController();
  const signal = recordRequest.signal;
  $("#records").setAttribute("aria-busy", "true");
  $("#records-message").textContent = "Cargando registros…";
  $("#prev").disabled = $("#next").disabled = true;
  try {
    const params = new URLSearchParams({ page: state.page, limit: 10 });
    for (const [key, selector] of [
      ["rule", "#rule"],
      ["collection", "#collection"],
      ["status", "#status"],
      ["documentId", "#document-id"],
    ]) {
      const value = $(selector).value.trim();
      if (value) params.set(key, value);
    }
    const data = await get(`/records?${params}`, signal);
    state.pages = data.pagination.pages;
    $("#records").replaceChildren(...data.items.map(recordView));
    $("#records-message").textContent = data.items.length
      ? ""
      : "No hay registros para estos filtros.";
    $("#record-count").textContent =
      `${format(data.pagination.total)} operaciones`;
    $("#record-page").textContent = state.pages
      ? `Página ${state.page} de ${format(state.pages)}`
      : "Sin resultados";
    $("#prev").disabled = state.page <= 1;
    $("#next").disabled = state.page >= state.pages;
  } catch (error) {
    if (error.name !== "AbortError") {
      $("#records").replaceChildren();
      $("#records-message").textContent = error.message;
      $("#record-page").textContent = "";
    }
  } finally {
    if (!signal.aborted) $("#records").setAttribute("aria-busy", "false");
  }
}

async function loadFindings() {
  $("#finding-prev").disabled = $("#finding-next").disabled = true;
  try {
    const data = await get(`/findings?page=${state.findingsPage}&limit=5`);
    state.findingsPages = data.pagination.pages;
    $("#finding-count").textContent = `${format(data.pagination.total)} grupos`;
    $("#findings").replaceChildren(
      ...data.items.map((item) => {
        const card = el("article", "finding");
        card.append(
          el(
            "h3",
            "",
            `IMDb ${item.imdbId} · ${item.movies.length} películas conservadas`,
          ),
          el("p", "", item.reason),
        );
        const scroll = el("div", "table-scroll"),
          table = el("table"),
          head = el("thead"),
          row = el("tr"),
          body = el("tbody");
        for (const title of ["Película / ID", "Año", "Duración", "Dirección"])
          row.append(el("th", "", title));
        head.append(row);
        for (const movie of item.movies) {
          const row = el("tr"),
            title = el("td");
          title.append(
            el("span", "record-title", movie.title),
            el("span", "record-subtitle", movie._id),
          );
          row.append(
            title,
            el(
              "td",
              "",
              movie.year_end
                ? `${movie.year}–${movie.year_end}`
                : (movie.year ?? "Desconocido"),
            ),
            el(
              "td",
              "",
              movie.runtime ? `${movie.runtime} min` : "Desconocida",
            ),
            el("td", "", movie.directors?.join(", ") || "Sin información"),
          );
          body.append(row);
        }
        table.append(head, body);
        scroll.append(table);
        card.append(scroll);
        return card;
      }),
    );
    if (!data.items.length)
      $("#findings").append(
        el(
          "p",
          "explanation",
          "No hay grupos de identidad pendientes de revisión.",
        ),
      );
    $("#finding-page").textContent = state.findingsPages
      ? `${state.findingsPage} de ${state.findingsPages}`
      : "Sin pendientes";
    $("#finding-prev").disabled = state.findingsPage <= 1;
    $("#finding-next").disabled = state.findingsPage >= state.findingsPages;
  } catch (error) {
    $("#findings").replaceChildren(el("p", "explanation", error.message));
  }
}

$("#audit-filters").addEventListener("submit", (event) => {
  event.preventDefault();
  state.page = 1;
  loadRecords();
});
$("#reset").addEventListener("click", () => {
  for (const selector of ["#rule", "#collection", "#status", "#document-id"])
    $(selector).value = "";
  state.page = 1;
  loadRecords();
});
$("#refresh").addEventListener("click", () => {
  loadSummary();
  loadRecords();
  loadFindings();
});
for (const [id, step] of [
  ["prev", -1],
  ["next", 1],
])
  $("#" + id).addEventListener("click", () => {
    state.page += step;
    loadRecords();
  });
for (const [id, step] of [
  ["finding-prev", -1],
  ["finding-next", 1],
])
  $("#" + id).addEventListener("click", () => {
    state.findingsPage += step;
    loadFindings();
  });
loadSummary().then(loadRecords);
loadFindings();
setInterval(() => {
  if (!document.hidden) loadSummary();
}, 10000);
