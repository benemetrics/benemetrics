/**
 * Admin API test: the notification DLQ lives in JetStream and is fed by
 * MAX_DELIVERIES advisories. The original delivery stays in the QUEUE
 * stream, so the API resolves it back by `stream_seq` to list, page,
 * dismiss or resend it.
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "bun:test";
import type { NatsConnection } from "@nats-io/transport-node";
import { jetstreamManager } from "@nats-io/jetstream";
import {
  ADMIN_HEADERS,
  connectTestNats,
  handleFetch,
  TEST_ORIGIN,
  json,
  startTestApp,
  waitFor,
  type TestApp,
} from "./test-helpers";
import { STREAMS, TOPICS } from "../nats";
import { STREAM_CONSUMERS } from "../stream-consumers";

let nats: NatsConnection;
let jsm: Awaited<ReturnType<typeof jetstreamManager>>;
let app: TestApp;

const ADVISORY = `$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.QUEUE.${STREAM_CONSUMERS.notifications}`;

// A channel that fails immediately, so the consumer naks and the original
// stays in the QUEUE stream for the API to resolve. The id must be real:
// unknown ids are dropped as unknown-channel instead of staying queued.
async function failingChannel(name: string): Promise<Record<string, unknown>> {
  const created = await json<{ id: string }>(
    await handleFetch(`${TEST_ORIGIN}/api/projects/${app.projectId}/channels`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        name,
        type: "webhook",
        config: { url: "http://127.0.0.1:1/hook" },
      }),
    }),
  );
  return { id: created.id, name, type: "webhook" };
}

async function publishDeadLetter(
  title: string,
  channelName: string,
): Promise<number> {
  const original = await jsm.jetstream().publish(
    TOPICS.NOTIFY,
    new TextEncoder().encode(
      JSON.stringify({
        notification: { title },
        channel: await failingChannel(channelName),
      }),
    ),
  );
  const advisory = await jsm.jetstream().publish(
    ADVISORY,
    new TextEncoder().encode(
      JSON.stringify({
        stream: STREAMS.QUEUE,
        consumer: STREAM_CONSUMERS.notifications,
        deliveries: 5,
        stream_seq: original.seq,
      }),
    ),
  );
  return advisory.seq;
}

interface DeadLetter {
  seq: number;
  notification: { title: string } | null;
  channel: { name: string } | null;
  attempts: number;
  error: string;
}

async function list(query = "limit=100"): Promise<DeadLetter[]> {
  const response = await handleFetch(
    `${TEST_ORIGIN}/api/notifications/dlq?${query}`,
    {
      headers: ADMIN_HEADERS,
    },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as DeadLetter[];
}

function dlq(path: string, method: string): Promise<Response> {
  return handleFetch(`${TEST_ORIGIN}/api/notifications/dlq/${path}`, {
    method,
    headers: ADMIN_HEADERS,
  });
}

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

describe("Admin: notification DLQ", () => {
  it("resolves advisories to their original deliveries and dismisses one", async () => {
    const seqA = await publishDeadLetter("First", "webhook-a");
    const seqB = await publishDeadLetter("Second", "webhook-b");

    const entries = await list();
    expect(entries.map((entry) => entry.seq)).toEqual([seqB, seqA]);
    expect(entries[0]).toMatchObject({
      notification: { title: "Second" },
      channel: { name: "webhook-b" },
      attempts: 5,
      error: "max deliveries exceeded",
    });

    const dismiss = await dlq(String(seqB), "DELETE");
    expect(dismiss.status).toBe(200);
    expect(await dismiss.json()).toEqual({ dismissed: true });
    expect((await list()).map((entry) => entry.seq)).toEqual([seqA]);
  });

  it("pages newest-first with the cursor", async () => {
    const oldest = await publishDeadLetter("Page 1", "webhook-p1");
    const middle = await publishDeadLetter("Page 2", "webhook-p2");
    const newest = await publishDeadLetter("Page 3", "webhook-p3");

    const first = await list("limit=2");
    expect(first.map((entry) => entry.seq)).toEqual([newest, middle]);
    const second = await list(`limit=2&cursor=${first.at(-1)!.seq}`);
    expect(second.map((entry) => entry.seq)).toEqual([oldest]);
  });

  it("resends the original delivery and drops the entry", async () => {
    const seq = await publishDeadLetter("Resend me", "webhook-resend");
    const received: string[] = [];
    const subscription = nats.subscribe(TOPICS.NOTIFY);
    const pump = (async () => {
      for await (const message of subscription) {
        received.push(new TextDecoder().decode(message.data));
      }
    })();
    await nats.flush();

    try {
      expect((await dlq(`${seq}/resend`, "POST")).status).toBe(200);
      await waitFor(
        async () => received.some((payload) => payload.includes("Resend me")),
        (republished) => republished,
        10000,
      );
      expect(
        received.filter((payload) => payload.includes("Resend me")),
      ).toHaveLength(1);
      expect(await list()).toEqual([]);
    } finally {
      subscription.unsubscribe();
      await pump;
    }
  });

  it("answers unknown entries: dismiss is a no-op, resend is a 404", async () => {
    const dismiss = await dlq("999999999", "DELETE");
    expect(dismiss.status).toBe(200);
    expect(await dismiss.json()).toEqual({ dismissed: false });
    expect((await dlq("999999999/resend", "POST")).status).toBe(404);
  });

  it("answers an empty list when the DLQ has no entries", async () => {
    expect(await list()).toEqual([]);
  });
});
