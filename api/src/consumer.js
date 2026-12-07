import { MongoClient } from "mongodb";
import { connectBroker, confirmed } from "./broker.js";
import { processInteraction, validateEvent } from "./ingestion.js";
const client = new MongoClient(
  process.env.MONGODB_URI || "mongodb://mongo:27017",
  { serverSelectionTimeoutMS: 5000 },
);
const db = client.db(process.env.MONGODB_DATABASE || "peliculas-proyectos");
let stopping = false,
  connection;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => {
    stopping = true;
    connection?.close().catch(() => {});
  });
while (!stopping) {
  try {
    await client.connect();
    if (
      (await db.collection("system_state").countDocuments({
        _id: { $in: ["deterministic_cleanup", "semantic_cleanup"] },
        status: "complete",
      })) !== 2
    ) {
      await pause(3000);
      continue;
    }
    await db
      .collection("reviews")
      .createIndex({ movie_id: 1, user_id: 1 }, { unique: true });
    const broker = await connectBroker();
    connection = broker.connection;
    const channel = broker.channel;
    const closed = new Promise((resolve) => connection.once("close", resolve));
    await channel.prefetch(1);
    const publish = (event) =>
      confirmed(channel, "flix.events", "review.persisted", event);
    // Recuperar eventos guardados cuya notificación pudo quedar pendiente.
    for await (const event of db
      .collection("interaction_events")
      .find({ status: { $in: ["received", "applied"] } }))
      await processInteraction(db, event.event, publish);
    await channel.consume("reviews.submit", async (message) => {
      if (!message) return;
      let event;
      try {
        event = JSON.parse(message.content);
        validateEvent(event);
      } catch {
        channel.reject(message, false);
        return;
      }
      try {
        const result = await processInteraction(db, event, publish);
        if (result === "conflict" || result === "rejected")
          channel.reject(message, false);
        else channel.ack(message);
        console.log("[ingestion]", event.requestId, result);
      } catch (error) {
        console.error("[ingestion] Se reintentará:", error.message);
        // El cierre devuelve la entrega sin confirmar a la cola.
        await connection.close().catch(() => {});
      }
    });
    console.log("[ingestion] Esperando valoraciones.");
    await closed;
  } catch (error) {
    console.error("[ingestion]", error.message);
    await connection?.close().catch(() => {});
  }
  if (!stopping) await pause(3000);
}
await client.close();
