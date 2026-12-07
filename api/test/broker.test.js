import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { confirmed } from "../src/broker.js";

function channel(publish) {
  const emitter = new EventEmitter();
  emitter.publish = publish.bind(emitter);
  return emitter;
}
const event = { eventId: "delivery-test" };

test("publicación persistente requiere confirmación y rechaza mensajes sin ruta", async () => {
  const accepted = channel(function (_exchange, _key, _body, options, confirm) {
    assert.equal(options.persistent, true);
    assert.equal(options.mandatory, true);
    queueMicrotask(() => confirm(null));
  });
  await confirmed(accepted, "", "queue", event);
  const returned = channel(function (_exchange, _key, _body, options, confirm) {
    queueMicrotask(() => {
      this.emit("return", { properties: { messageId: options.messageId } });
      confirm(null);
    });
  });
  await assert.rejects(confirmed(returned, "", "missing", event), /cola/);
  assert.equal(returned.listenerCount("return"), 0);
});

test("cierre o fallo de publicación no deja confirmaciones ni listeners pendientes", async () => {
  const closed = channel(function () {
    queueMicrotask(() => this.emit("close"));
  });
  await assert.rejects(confirmed(closed, "", "queue", event), /canal/);
  const thrown = channel(function () {
    throw new Error("publish failed");
  });
  await assert.rejects(confirmed(thrown, "", "queue", event), /publish failed/);
  assert.equal(closed.listenerCount("close"), 0);
  assert.equal(thrown.listenerCount("return"), 0);
});

test(
  "RabbitMQ real: reconecta tras cerrar el canal y rechaza rutas inexistentes",
  { skip: !process.env.TEST_RABBITMQ_HOST },
  async () => {
    const { Publisher, connectBroker } = await import("../src/broker.js");
    const { randomUUID } = await import("node:crypto");
    const previousHost = process.env.RABBITMQ_HOST;
    process.env.RABBITMQ_HOST = process.env.TEST_RABBITMQ_HOST;
    const publisher = new Publisher();
    let checker;
    try {
      const first = { requestId: randomUUID() };
      await publisher.submit(first);
      const old = await publisher.pending;
      await old.channel.close();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const second = { requestId: randomUUID() };
      await publisher.submit(second);
      assert.notEqual((await publisher.pending).channel, old.channel);
      checker = await connectBroker();
      const rows = [];
      for (let i = 0; i < 2; i++) {
        const message = await checker.channel.get("reviews.submit", {
          noAck: false,
        });
        assert.ok(message);
        rows.push(JSON.parse(message.content));
        checker.channel.ack(message);
      }
      assert.deepEqual(
        rows.map((r) => r.requestId),
        [first.requestId, second.requestId],
      );
      await assert.rejects(
        confirmed(checker.channel, "", "missing-" + randomUUID(), {
          eventId: randomUUID(),
        }),
        /cola/,
      );
    } finally {
      await publisher.close();
      await checker?.connection.close();
      if (previousHost === undefined) delete process.env.RABBITMQ_HOST;
      else process.env.RABBITMQ_HOST = previousHost;
    }
  },
);
