import amqp from "amqplib";
export const queueOptions = {
  durable: true,
  arguments: {
    "x-dead-letter-exchange": "",
    "x-dead-letter-routing-key": "reviews.invalid",
  },
};
export async function topology(channel) {
  await channel.assertQueue("reviews.invalid", { durable: true });
  await channel.assertQueue("reviews.submit", queueOptions);
  await channel.assertExchange("flix.events", "topic", { durable: true });
  await channel.assertQueue("recommendations.invalid", { durable: true });
  await channel.assertQueue("recommendations.refresh", {
    durable: true,
    arguments: {
      "x-dead-letter-exchange": "",
      "x-dead-letter-routing-key": "recommendations.invalid",
    },
  });
  await channel.bindQueue(
    "recommendations.refresh",
    "flix.events",
    "review.persisted",
  );
}
export async function connectBroker() {
  const connection = await amqp.connect(
    {
      hostname: process.env.RABBITMQ_HOST || "rabbitmq",
      username: process.env.RABBITMQ_USER || "flix",
      password: process.env.RABBITMQ_PASSWORD || "flix-local",
      heartbeat: 10,
    },
    { timeout: 5000 },
  );
  connection.on("error", (error) => console.error("[broker]", error.message));
  try {
    const channel = await connection.createConfirmChannel();
    channel.on("error", (error) =>
      console.error("[broker channel]", error.message),
    );
    await topology(channel);
    return { connection, channel };
  } catch (error) {
    await connection.close().catch(() => {});
    throw error;
  }
}
export async function confirmed(channel, exchange, routingKey, event) {
  const messageId = event.requestId || event.eventId;
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      channel.off("close", onClose);
      channel.off("return", onReturn);
    };
    const finish = (error) => {
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onClose = () =>
      finish(new Error("El canal se cerró antes de confirmar el mensaje."));
    const onReturn = (message) => {
      if (message.properties.messageId === messageId) {
        finish(new Error("El mensaje no pudo entregarse a una cola."));
      }
    };
    const timer = setTimeout(
      () => finish(new Error("El broker no confirmó el mensaje.")),
      5000,
    );
    timer.unref();
    channel.once("close", onClose);
    channel.on("return", onReturn);
    try {
      channel.publish(
        exchange,
        routingKey,
        Buffer.from(JSON.stringify(event)),
        {
          persistent: true,
          mandatory: true,
          contentType: "application/json",
          messageId,
        },
        (error) => finish(error),
      );
    } catch (error) {
      finish(error);
    }
  });
}
export class Publisher {
  async submit(event) {
    try {
      if (!this.pending) {
        const pending = connectBroker();
        this.pending = pending;
        const invalidate = () => {
          if (this.pending === pending) this.pending = null;
        };
        pending.then(({ connection, channel }) => {
          connection.once("close", invalidate);
          channel.once("close", () => {
            invalidate();
            connection.close().catch(() => {});
          });
        }, invalidate);
      }
      const { channel } = await this.pending;
      await confirmed(channel, "", "reviews.submit", event);
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  async close() {
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      try {
        const { connection } = await pending;
        await connection.close();
      } catch {}
    }
  }
}
