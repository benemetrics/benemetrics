/**
 * Hop 2 — NATS -> ClickHouse (engine configuration + ack path).
 *
 * This test owns the engine configuration: a message published straight
 * to JetStream is inserted by the NATS table engine + materialized view,
 * the durable consumer acknowledges it only after the insert, and a
 * redelivered id collapses in ReplacingMergeTree (FINAL reads).
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import type { NatsConnection } from "@nats-io/transport-node";
import {
  jetstream as createJetstream,
  type JetStreamClient,
} from "@nats-io/jetstream";
import { eventsDAO } from "clickhouse";
import {
  connectTestNats,
  startTestApp,
  waitForConsumerAck,
  waitForStoredEvent,
  makeEventPublisher,
} from "./test-helpers";
let nats: NatsConnection;
let jetstream: JetStreamClient;
const publishEventMessage = makeEventPublisher(() => jetstream);

beforeAll(async () => {
  nats = await connectTestNats();
  jetstream = createJetstream(nats);
});

afterAll(async () => {
  await nats.close();
});

describe("Hop 2: NATS -> ClickHouse", () => {
  it("inserts a directly published message and acknowledges after the insert", async () => {
    const app = await startTestApp();
    const eventId = crypto.randomUUID();
    const message = {
      id: eventId,
      projectId: app.projectId,
      appId: app.appId,
      envelopeHeader: JSON.stringify({ event_id: eventId }),
      envelopeItems: JSON.stringify([
        {
          header: { type: "event", length: 0 },
          payload: { event_id: eventId, message: "hop two", level: "error" },
        },
      ]),
      receivedAt: new Date().toISOString(),
      type: "store",
    };

    const first = await publishEventMessage(message, app.projectId, app.appId);
    const stored = await waitForStoredEvent(eventId);
    expect(stored.projectId).toBe(app.projectId);
    expect(stored.appId).toBe(app.appId);
    expect(JSON.parse(stored.envelopeItems)[0].payload.message).toBe("hop two");

    // The insert is what unblocks the consumer's ack.
    await waitForConsumerAck("clickhouse-events", first.seq);

    // A redelivery of the identical message collapses under FINAL: the
    // project still holds exactly one row for the event id.
    const second = await publishEventMessage(message, app.projectId, app.appId);
    await waitForConsumerAck("clickhouse-events", second.seq);

    const data = await eventsDAO.list({
      projectId: app.projectId,
      limit: 100,
    });
    expect(data.filter((event) => event.id === eventId)).toHaveLength(1);
  });

  // An SDK retry is a new message for the same event id, received later.
  it.todo("stores a retried event id once", async () => {
    const app = await startTestApp();
    const eventId = crypto.randomUUID();
    for (const offset of [0, 1000]) {
      const { seq } = await publishEventMessage(
        {
          id: eventId,
          projectId: app.projectId,
          appId: app.appId,
          envelopeHeader: JSON.stringify({ event_id: eventId }),
          envelopeItems: "[]",
          receivedAt: new Date(Date.now() + offset).toISOString(),
          type: "envelope",
        },
        app.projectId,
        app.appId,
      );
      await waitForConsumerAck("clickhouse-events", seq);
    }

    const data = await eventsDAO.list({
      projectId: app.projectId,
      limit: 100,
    });
    expect(data.filter((event) => event.id === eventId)).toHaveLength(1);
  });
});
