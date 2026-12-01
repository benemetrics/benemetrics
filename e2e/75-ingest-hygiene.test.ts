/**
 * E2E Test: ingestion hygiene caps over a real HTTP listener.
 *
 * Bounds the work a single request can cause: the item-count cap, the
 * streamed body cap and the decompressed gzip cap. These are the caps the
 * reverse proxy cannot enforce.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  makeEventWaiters,
  startTestServer,
  type TestServer,
} from "./test-helpers";
let testServer: TestServer;
const { waitForEvent } = makeEventWaiters(
  () => testServer.baseUrl,
  () => testServer.appId,
);

interface EnvelopeItem {
  header: Record<string, unknown>;
  payload: unknown;
}

function envelope(
  items: EnvelopeItem[],
  eventId = crypto.randomUUID(),
): string {
  const lines = [
    JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }),
  ];
  for (const item of items) {
    lines.push(JSON.stringify(item.header));
    lines.push(JSON.stringify(item.payload));
  }
  return `${lines.join("\n")}\n`;
}

function eventItem(message: string): EnvelopeItem {
  return {
    header: { type: "event", content_type: "application/json" },
    payload: { event_id: crypto.randomUUID(), message, level: "error" },
  };
}

async function send(
  body: string | Uint8Array,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${testServer.baseUrl}/api/1/envelope/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_key=${encodeURIComponent(testServer.publicKey)}, sentry_version=7`,
      ...headers,
    },
    body: body as BodyInit,
  });
}

describe("Ingestion hygiene", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("accepts a normal envelope", async () => {
    const response = await send(envelope([eventItem("hygiene ok")]));
    expect(response.status).toBe(200);
  }, 30000);

  it("rejects an envelope with too many items and stores nothing", async () => {
    const eventId = crypto.randomUUID();
    const items = Array.from({ length: 101 }, (_, i) => eventItem(`item ${i}`));
    const response = await send(envelope(items, eventId));
    expect(response.status).toBe(413);

    // A normal envelope sent afterwards lands, so the rejected one would
    // have landed by then too.
    const marker = crypto.randomUUID();
    expect((await send(envelope([eventItem("after")], marker))).status).toBe(
      200,
    );
    await waitForEvent(marker);
    const rejected = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/events/${eventId}`,
      { headers: ADMIN_HEADERS },
    );
    expect(rejected.status).toBe(404);
  }, 30000);

  it("rejects a body over the streaming cap", async () => {
    const huge = "x".repeat(2 * 1024 * 1024);
    const response = await send(envelope([eventItem(huge)]));
    expect(response.status).toBe(413);
  }, 30000);

  it("rejects a gzip body over the decompressed cap", async () => {
    const huge = "y".repeat(5 * 1024 * 1024);
    const gzipped = Bun.gzipSync(
      new TextEncoder().encode(envelope([eventItem(huge)])),
    );
    const response = await send(gzipped, { "Content-Encoding": "gzip" });
    expect(response.status).toBe(413);
  }, 40000);
});
