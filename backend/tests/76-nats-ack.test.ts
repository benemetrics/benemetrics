import { expect, it } from "bun:test";
import { connect } from "@nats-io/transport-node";
import { jetstreamManager } from "@nats-io/jetstream";
import { Bucket } from "../nats-bucket";

it("returns from a batch only after JetStream has stored its messages", async () => {
  const nats = await connect({
    servers: process.env.NATS_SERVERS || "nats://localhost:4222",
    user: process.env.NATS_AUTH_USER || "sentries-auth",
    pass: process.env.NATS_AUTH_PASSWORD || "sentries-dev-auth-pass",
  });
  const manager = await jetstreamManager(nats);
  const stream = `ACK_TEST_${crypto.randomUUID().replaceAll("-", "")}`;
  const subject = `ack_test.${stream}`;
  const bucket = new Bucket((target, payload) => manager.jetstream().publish(target, payload));
  try {
    await manager.streams.add({ name: stream, subjects: [subject] });
    await Promise.all([bucket.push(subject, { id: 1 }), bucket.push(subject, { id: 2 })]);
    const stored = await manager.streams.getMessage(stream, { seq: 1 });
    expect(new TextDecoder().decode(stored?.data)).toBe('{"id":1}\n{"id":2}\n');
  } finally {
    await bucket.stop();
    await manager.streams.delete(stream);
    await nats.close();
  }
}, 10000);
