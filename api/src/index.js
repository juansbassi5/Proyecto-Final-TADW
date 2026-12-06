import express from "express";
import { Publisher } from "./broker.js";
import { interactionsRouter } from "./interactions.js";
const publisher = new Publisher();
import { MongoClient } from "mongodb";
import { catalogRouter } from "./catalog.js";
import { auditRouter } from "./audit.js";
import { recommendationsRouter } from "./recommendations.js";

const port = Number(process.env.PORT ?? 3000);
const mongoUrl = process.env.MONGODB_URI ?? "mongodb://mongo:27017";
const databaseName = "peliculas-proyectos";

const client = new MongoClient(mongoUrl, {
    serverSelectionTimeoutMS: 5000,
});

async function start() {
    await client.connect();
    const db = client.db(databaseName);

    const app = express();
    app.use(express.json({ limit: "16kb" }));

    app.get("/health", async (_req, res) => {
        try {
            await db.command({ ping: 1 });
            res.json({ status: "ok", database: "connected" });
        } catch {
            res.status(503).json({
                status: "unavailable",
                database: "disconnected",
            });
        }
    });

    app.use("/api/audit", auditRouter(db));
    app.use("/api", recommendationsRouter());
    app.use("/api", interactionsRouter(db, publisher));
    app.use("/api", catalogRouter(db));
    app.use((_req, res) => res.status(404).json({ error: "Ruta no encontrada." }));
    app.use((error, _req, res, _next) => {
        const status = error.status === 400 ? 400 : 503;
        if (status === 503) console.error("Error consultando el catálogo:", error.message);
        res.status(status).json({
            error: status === 400 ? error.message : "El catálogo no está disponible temporalmente.",
        });
    });

    const server = app.listen(port, "0.0.0.0", () => {
        console.log(`API escuchando en el puerto ${port}`);
    });

    for (const signal of ["SIGINT", "SIGTERM"]) {
        process.once(signal, () => {
            server.close(async () => {
                await publisher.close();
                await client.close();
                process.exit(0);
            });
        });
    }
}

start().catch(async (error) => {
    console.error("No se pudo iniciar la API:", error.message);
    await client.close();
    process.exit(1);
});
