import express from "express";
import { MongoClient } from "mongodb";
import { AssistantJobs, publicJob } from "./assistant-jobs.js";
import { apiError } from "./errors.js";

const client = new MongoClient(
  process.env.MONGODB_URI || "mongodb://mongo:27017",
);
await client.connect();
const jobs = new AssistantJobs(
  client.db(process.env.MONGODB_DATABASE || "peliculas-proyectos"),
);
const app = express();
app.use(express.json({ limit: "32kb" }));
app.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.get("/status", (_req, res) => res.json(jobs.state));
app.post("/translations", async (req, res) => {
  const job = await jobs.translation(req.body);
  res.status(job.status === "complete" ? 200 : 202).json(publicJob(job));
});
app.post("/titles", async (req, res) => {
  const job = await jobs.titles(req.body?.titles);
  res.status(job.status === "complete" ? 200 : 202).json(publicJob(job));
});
app.post("/chat", async (req, res) => {
  const job = await jobs.chat(req.body);
  res.status(job.status === "complete" ? 200 : 202).json(publicJob(job));
});
app.get("/jobs/:id", async (req, res) => {
  if (!/^[a-f0-9]{64}$/.test(req.params.id))
    return res.status(400).json({ error: "Consulta inválida." });
  const job = await jobs.jobs.findOne({ _id: req.params.id });
  if (!job) return res.status(404).json({ error: "Consulta no encontrada." });
  res.json(publicJob(job));
});
app.use(apiError);
const server = app.listen(8001, "0.0.0.0", () =>
  console.log("[assistant] Escuchando en 8001."),
);
jobs.run().catch((error) => {
  console.error("[assistant]", error.message);
  process.exit(1);
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    jobs.close();
    server.close(async () => {
      await client.close();
      process.exit(0);
    });
  });
