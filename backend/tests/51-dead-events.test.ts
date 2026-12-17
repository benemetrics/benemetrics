/**
 * Admin API test: the events consumer's DLQ entries live in JetStream, fed by
 * MAX_DELIVERIES advisories into the same DLQ stream as the notifications'.
 * The original event stays in the CONSUMERS stream (the backend consumer
 * never acks a message with a line it cannot parse), so the API resolves it
 * back by `stream_seq` to list, dismiss or resend it. The paging math and the
 * input checks are unit tested (backend/unit/dead-events.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "bun:test";
import type { NatsConnection } from "@nats-io/transport-node";
import { jetstreamManager } from "@nats-io/jetstream";
import {
  ADMIN_HEADERS,
  connectTestNats,
  handleFetch,
  TEST_ORIGIN,
  startTestApp,
  type TestApp,
} from "./test-helpers";
import { MAX_DELIVERIES, STREAMS, TOPICS } from "../nats";

let nats: NatsConnection;
let jsm: Awaited<ReturnType<typeof jetstreamManager>>;
let app: TestApp;

interface DeadEvent {
  seq: number;
  subject: string | null;
  preview: string | null;
  attempts: number;
  error: string;
}

const get = (path: string) =>
  handleFetch(`${TEST_ORIGIN}/api/${path}`, { headers: ADMIN_HEADERS });

async function list(): Promise<DeadEvent[]> {
  const response = await get("dead-events?limit=100");
  expect(response.status).toBe(200);
  return (await response.json()) as DeadEvent[];
}

const entry = (seq: number, method: string, path = "") =>
  handleFetch(`${TEST_ORIGIN}/api/dead-events/${seq}${path}`, {
    method,
    headers: ADMIN_HEADERS,
  });

/** An event line the consumer cannot parse, and the advisory that it ran out of deliveries. */
async function deadEvent(line: string) {
  const subject = `${TOPICS.EVENTS}.${app.projectId}.${app.appId}`;
  const original = await jsm
    .jetstream()
    .publish(subject, new TextEncoder().encode(line));
  const advisory = await jsm.jetstream().publish(
    MAX_DELIVERIES.events,
    new TextEncoder().encode(
      JSON.stringify({
        stream: STREAMS.CONSUMERS,
        deliveries: 100,
        stream_seq: original.seq,
      }),
    ),
  );
  return { subject, original: original.seq, advisory: advisory.seq };
}

const stored = async (seq: number) =>
  (await jsm.streams.getMessage(STREAMS.CONSUMERS, { seq })) !== null;

beforeAll(async () => {
  nats = await connectTestNats();
  jsm = await jetstreamManager(nats);
  app = await startTestApp();
});

beforeEach(async () => {
  await jsm.streams.purge(STREAMS.DLQ);
});

afterAll(async () => {
  await nats.close();
});

describe("Admin: dead events", () => {
  it("lists the events advisories only, resolved to their originals, and dismisses one with its original", async () => {
    const first = await deadEvent("{not json");
    expect(await (await get("notifications/dlq")).json()).toEqual([]);
    const notification = await jsm.jetstream().publish(
      MAX_DELIVERIES.notifications,
      new TextEncoder().encode(JSON.stringify({ stream_seq: 1, deliveries: 5 })),
    );
    const second = await deadEvent("{still not json");

    const entries = await list();
    expect(entries.map(({ seq }) => seq)).toEqual([second.advisory, first.advisory]);
    expect(entries[0]).toMatchObject({
      subject: second.subject,
      preview: "{still not json",
      attempts: 100,
      error: "max deliveries exceeded",
    });
    expect(
      ((await (await get("notifications/dlq")).json()) as { seq: number }[]).map(
        ({ seq }) => seq,
      ),
    ).toEqual([notification.seq]);

    expect((await entry(second.advisory, "DELETE")).status).toBe(200);
    expect((await list()).map(({ seq }) => seq)).toEqual([first.advisory]);
    expect(await stored(second.original)).toBe(false);

    await entry(first.advisory, "DELETE");
  });

  it("resends the original to its subject and drops the entry", async () => {
    const dead = await deadEvent("{resend me");

    expect((await entry(dead.advisory, "POST", "/resend")).status).toBe(200);

    expect(await list()).toEqual([]);
    expect(await stored(dead.original)).toBe(false);
    const republished = (await jsm.streams.getMessage(STREAMS.CONSUMERS, {
      last_by_subj: dead.subject,
    }))!;
    expect(republished.seq).toBeGreaterThan(dead.original);
    expect(new TextDecoder().decode(republished.data)).toBe("{resend me");

    await jsm.streams.deleteMessage(STREAMS.CONSUMERS, republished.seq, true);
  });
});
