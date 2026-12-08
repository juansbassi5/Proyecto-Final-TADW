const labels = new Map();
const pending = new Set();
const failed = new Set();
let language = "original";
let timer;
let running = false;

export function setTitleLanguage(value) {
  language = value;
  failed.clear();
  const status = document.getElementById("title-status");
  if (status) status.hidden = true;
  if (value !== "es") pending.clear();
}

export function renderTitle(node) {
  const original = node.dataset.movieTitle;
  const spanish = language === "es";
  const label = spanish && labels.get(original) || original;
  if (node.textContent !== label) node.textContent = label;
  if (spanish && !labels.has(original) && !failed.has(original)) {
    pending.add(original);
    if (!running && !timer) timer = setTimeout(flush, 50);
  }
}

async function flush() {
  timer = null;
  const batch = [...pending].slice(0, 32);
  if (!batch.length || language !== "es") return;
  running = true;
  try {
    const response = await fetch("/api/assistant/titles", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ titles: batch }),
    });
    if (!response.ok) throw new Error();
    let job = await response.json();
    while (job.status === "queued" || job.status === "running") {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const response = await fetch("/api/assistant/jobs/" + job.jobId);
      if (!response.ok) throw new Error();
      job = await response.json();
    }
    if (job.status !== "complete") throw new Error();
    for (const {original, label} of job.result.titles) labels.set(original, label);
  } catch {
    for (const title of batch) failed.add(title);
  } finally {
    for (const title of batch) pending.delete(title);
    document.querySelectorAll("[data-movie-title]").forEach(renderTitle);
    const status = document.getElementById("title-status");
    if (status) status.hidden = language !== "es" || !failed.size;
    running = false;
    if (pending.size && language === "es") timer = setTimeout(flush, 50);
  }
}
