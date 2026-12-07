import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import {
  AI_MODEL,
  AI_VERSION,
  prepareAssistantModel,
  generate,
  translate,
} from "./assistant-model.js";
import { chatCandidates, answerChat } from "./assistant-catalog.js";

export function validateTranslation(body) {
  if (
    !body ||
    Object.keys(body).some(
      (key) => !["collection", "id", "field", "language"].includes(key),
    ) ||
    !["movies", "reviews"].includes(body.collection) ||
    typeof body.id !== "string" ||
    !/^[a-f0-9]{24}$/i.test(body.id) ||
    body.language !== "es" ||
    !(
      body.collection === "movies" ? ["plot", "fullplot"] : ["comment"]
    ).includes(body.field)
  ) {
    throw Object.assign(
      new Error(
        "Traducción inválida: elegí una sinopsis o reseña y el idioma es.",
      ),
      { status: 400 },
    );
  }
  return body;
}

export function validateChat(body) {
  if (
    !body ||
    Object.keys(body).some((key) => !["question", "history"].includes(key)) ||
    typeof body.question !== "string" ||
    body.question.trim().length < 3 ||
    body.question.length > 600 ||
    !Array.isArray(body.history || []) ||
    (body.history || []).length > 6
  )
    throw Object.assign(
      new Error("Escribí una consulta de 3 a 600 caracteres."),
      { status: 400 },
    );
  const history = (body.history || []).map((turn) => {
    if (
      !turn ||
      !["user", "assistant"].includes(turn.role) ||
      typeof turn.text !== "string" ||
      turn.text.length > 2000 ||
      !Array.isArray(turn.movieIds || []) ||
      (turn.movieIds || []).length > 3 ||
      (turn.movieIds || []).some(
        (id) => typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id),
      )
    )
      throw Object.assign(new Error("Historial de conversación inválido."), {
        status: 400,
      });
    return { role: turn.role, text: turn.text, movieIds: turn.movieIds || [] };
  });
  return { question: body.question.trim(), history };
}

export class AssistantJobs {
  constructor(db, { prepare = prepareAssistantModel, infer = generate } = {}) {
    this.db = db;
    this.jobs = db.collection("assistant_jobs");
    this.prepare = prepare;
    this.infer = infer;
    this.state = { ready: false, phase: "starting", model: AI_MODEL };
    this.stopping = false;
  }

  async enqueue(kind, payload) {
    if (!this.state.ready)
      throw Object.assign(
        new Error(
          this.state.phase === "cleaning"
            ? "La IA estará disponible al terminar la limpieza inicial."
            : "El asistente está cargando su modelo. Volvé a intentarlo en unos instantes.",
        ),
        { status: 503 },
      );
    const id = createHash("sha256")
      .update(
        JSON.stringify([AI_VERSION, AI_MODEL, this.digest, kind, payload]),
      )
      .digest("hex");
    const existing = await this.jobs.findOne({ _id: id });
    if (existing && ["queued", "running", "complete"].includes(existing.status))
      return existing;
    if (
      (await this.jobs.countDocuments({
        status: { $in: ["queued", "running"] },
      })) >= 40
    )
      throw Object.assign(
        new Error(
          "La IA tiene varias consultas en espera. Intentá nuevamente más tarde.",
        ),
        { status: 429 },
      );
    const now = new Date();
    const value = {
      kind,
      payload,
      status: "queued",
      priority: kind === "chat" ? 10 : 0,
      model: AI_MODEL,
      digest: this.digest,
      promptVersion: AI_VERSION,
      createdAt: now,
      updatedAt: now,
      expiresAt: kind === "chat" ? new Date(Date.now() + 7 * 86400000) : null,
    };
    if (existing?.status === "failed") {
      await this.jobs.updateOne(
        { _id: id, status: "failed" },
        { $set: value, $unset: { error: "", result: "", progress: "" } },
      );
    } else {
      await this.jobs.updateOne(
        { _id: id },
        { $setOnInsert: value },
        { upsert: true },
      );
    }
    return this.jobs.findOne({ _id: id });
  }

  async translation(body) {
    validateTranslation(body);
    const document = await this.db
      .collection(body.collection)
      .findOne({ _id: new ObjectId(body.id) });
    if (!document)
      throw Object.assign(new Error("Contenido no encontrado."), {
        status: 404,
      });
    const source = document[body.field];
    if (typeof source !== "string" || !source.trim())
      throw Object.assign(
        new Error("Este contenido no tiene texto para traducir."),
        { status: 400 },
      );
    if (source.length > 50000)
      throw Object.assign(
        new Error("Este texto supera el tamaño admitido para traducción."),
        { status: 400 },
      );
    const movie =
      body.collection === "movies"
        ? document
        : await this.db
            .collection("movies")
            .findOne({ _id: document.movie_id });
    const names = [
      movie?.title,
      ...(movie?.directors || []),
      ...(movie?.cast || []),
    ].filter((value) => typeof value === "string");
    return this.enqueue("translation", {
      source: source.trim(),
      names,
      language: "es",
    });
  }

  async chat(body) {
    const { question, history } = validateChat(body);
    return this.enqueue("chat", { question, history });
  }

  async process(job) {
    if (job.kind === "translation") {
      const text = await translate(
        job.payload.source,
        job.payload.names,
        async (done, total) => {
          await this.jobs.updateOne(
            { _id: job._id },
            { $set: { progress: { done, total }, updatedAt: new Date() } },
          );
        },
        this.infer,
      );
      return { text, language: "es", generated: true };
    }
    const titles = await this.db
      .collection("movies")
      .find({}, { projection: { title: 1 } })
      .toArray();
    const context = await chatCandidates(
      this.db,
      job.payload.question,
      job.payload.history,
      titles,
    );
    return answerChat(
      job.payload.question,
      job.payload.history,
      context,
      this.infer,
    );
  }

  async run() {
    await this.jobs.createIndex({ status: 1, priority: -1, createdAt: 1 });
    await this.jobs.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.jobs.updateMany(
      { status: "running" },
      { $set: { status: "queued", updatedAt: new Date() } },
    );
    await this.jobs.updateMany(
      { status: "queued", promptVersion: { $ne: AI_VERSION } },
      {
        $set: {
          status: "failed",
          error:
            "La versión de la IA cambió. Volvé a solicitar este contenido.",
          updatedAt: new Date(),
        },
      },
    );
    while (!this.stopping) {
      try {
        if (!this.state.ready) {
          const complete = await this.db
            .collection("system_state")
            .countDocuments({
              _id: { $in: ["deterministic_cleanup", "semantic_cleanup"] },
              status: "complete",
            });
          if (complete !== 2) {
            this.state = { ready: false, phase: "cleaning", model: AI_MODEL };
            await this.pause();
            continue;
          }
          this.state = {
            ready: false,
            phase: "loading_model",
            model: AI_MODEL,
          };
          this.digest = await this.prepare();
          this.state = { ready: true, phase: "ready", model: AI_MODEL };
          console.log(`[assistant] Modelo disponible: ${AI_MODEL}.`);
        }
        const job = await this.jobs.findOneAndUpdate(
          { status: "queued", digest: this.digest },
          { $set: { status: "running", updatedAt: new Date() } },
          { sort: { priority: -1, createdAt: 1 }, returnDocument: "after" },
        );
        if (!job) {
          await this.pause();
          continue;
        }
        try {
          const result = await this.process(job);
          await this.jobs.updateOne(
            { _id: job._id },
            { $set: { status: "complete", result, updatedAt: new Date() } },
          );
        } catch (error) {
          console.error("[assistant]", error.message);
          await this.jobs.updateOne(
            { _id: job._id },
            {
              $set: {
                status: "failed",
                error:
                  "La IA no pudo completar la consulta. Se conserva el contenido original; podés reintentar.",
                updatedAt: new Date(),
              },
            },
          );
        }
      } catch (error) {
        console.error("[assistant]", error.message);
        this.state = { ready: false, phase: "retrying", model: AI_MODEL };
        await this.pause(5000);
      }
    }
  }

  pause(ms = 1000) {
    return new Promise((resolve) => {
      this.timer = setTimeout(resolve, ms);
      this.wake = resolve;
    });
  }
  close() {
    this.stopping = true;
    clearTimeout(this.timer);
    this.wake?.();
  }
}

export function publicJob(job) {
  return {
    jobId: job._id,
    kind: job.kind,
    status: job.status,
    model: job.model,
    progress: job.progress,
    result: job.status === "complete" ? job.result : undefined,
    error: job.status === "failed" ? job.error : undefined,
  };
}
