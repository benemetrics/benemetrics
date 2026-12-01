/**
 * API Test: the ingest hygiene caps.
 *
 * The application bounds the number of items and spans per request.
 * Byte-size limits are a deployment concern.
 */

import { describe, it, expect, beforeAll, afterEach } from "bun:test";
import {
  ADMIN_HEADERS,
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  waitFor,
} from "./test-helpers";
let app: Awaited<ReturnType<typeof startTestApp>>;

const ENV_KEYS = [
  "INGEST_MAX_ENVELOPE_ITEMS",
  "INGEST_MAX_REPLAY_ITEMS",
  "INGEST_MAX_OTLP_SPANS",
];

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

async function ingestEnvelope(
  body: string,
  options: { contentType?: string } = {},
): Promise<Response> {
  const url = new URL(`${TEST_ORIGIN}/api/1/envelope/`);
  url.searchParams.set("sentry_key", app.publicKey);
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": options.contentType ?? "application/x-sentry-envelope",
    },
    body,
  });
}

function envelopeWithItems(count: number, itemSize = 10): string {
  const lines: string[] = [JSON.stringify({ event_id: crypto.randomUUID() })];
  for (let index = 0; index < count; index += 1) {
    const id = crypto.randomUUID();
    lines.push(
      JSON.stringify({ type: "event", content_type: "application/json" }),
    );
    lines.push(
      JSON.stringify({
        event_id: id,
        message: "x".repeat(itemSize),
        level: "error",
      }),
    );
  }
  return lines.join("\n");
}

function envelopeWithReplayItems(count: number, itemSize = 10): string {
  const lines: string[] = [JSON.stringify({ event_id: crypto.randomUUID() })];
  for (let index = 0; index < count; index += 1) {
    lines.push(
      JSON.stringify({
        type: "replay_recording",
        content_type: "application/json",
      }),
    );
    lines.push(
      JSON.stringify({ segment: `s-${index}`, data: "x".repeat(itemSize) }),
    );
  }
  return lines.join("\n");
}

beforeAll(async () => {
  app = await startTestApp();
});

// Each test sets only the caps it exercises.
afterEach(() => {
  for (const key of ENV_KEYS) setEnv(key, undefined);
});

describe("Ingest hygiene caps", () => {
  it("rejects an envelope with too many items with 413", async () => {
    setEnv("INGEST_MAX_ENVELOPE_ITEMS", "2");
    const response = await ingestEnvelope(envelopeWithItems(3));
    expect(response.status).toBe(413);
  });

  it("uses the replay item cap for replay envelopes", async () => {
    setEnv("INGEST_MAX_ENVELOPE_ITEMS", "2");
    setEnv("INGEST_MAX_REPLAY_ITEMS", "3");

    const allowed = await ingestEnvelope(envelopeWithReplayItems(3));
    expect(allowed.status).toBe(200);

    const rejected = await ingestEnvelope(envelopeWithReplayItems(4));
    expect(rejected.status).toBe(413);
  });

  it("accepts an envelope at the item cap", async () => {
    setEnv("INGEST_MAX_ENVELOPE_ITEMS", "2");
    const response = await ingestEnvelope(envelopeWithItems(2));
    expect(response.status).toBe(200);
  });

  it("answers a retried event with its event id", async () => {
    const id = crypto.randomUUID();
    const body = [
      JSON.stringify({ event_id: id }),
      JSON.stringify({ type: "event", content_type: "application/json" }),
      JSON.stringify({ event_id: id, message: "retried", level: "error" }),
    ].join("\n");

    const first = await ingestEnvelope(body);
    expect(first.status).toBe(200);
    const second = await ingestEnvelope(body);
    expect(second.status).toBe(200);
    expect(await first.json()).toEqual({ id });
    expect(await second.json()).toEqual({ id });
  });

  // BUG: a retry (same event_id) is stored again. The events table keys on
  // (projectId, receivedAt, id) and every retry gets a new receivedAt.
  it.failing("stores a retried event id once", async () => {
    const id = crypto.randomUUID();
    const body = [
      JSON.stringify({ event_id: id }),
      JSON.stringify({ type: "event", content_type: "application/json" }),
      JSON.stringify({
        event_id: id,
        message: "retried twice",
        level: "error",
      }),
    ].join("\n");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect((await ingestEnvelope(body)).status).toBe(200);
    }

    const stored = await waitFor(
      async () =>
        (
          (await (
            await fetch(
              `${TEST_ORIGIN}/api/apps/${app.appId}/events?limit=50`,
              {
                headers: ADMIN_HEADERS,
              },
            )
          ).json()) as { data: Array<{ id: string }> }
        ).data.filter((event) => event.id === id),
      (rows) => rows.length >= 2,
      5000,
    );
    expect(stored).toHaveLength(1);
  });

  it("rejects an OTLP request with too many spans", async () => {
    setEnv("INGEST_MAX_OTLP_SPANS", "1");
    const url = new URL(`${TEST_ORIGIN}/api/1/otlp/v1/traces`);
    url.searchParams.set("sentry_key", app.publicKey);
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: crypto.randomUUID().replace(/-/g, ""),
                    spanId: "a",
                  },
                  {
                    traceId: crypto.randomUUID().replace(/-/g, ""),
                    spanId: "b",
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    expect(response.status).toBe(413);
  });

  it("counts every span in one OTLP trace", async () => {
    setEnv("INGEST_MAX_OTLP_SPANS", "1");
    const url = new URL(`${TEST_ORIGIN}/api/1/otlp/v1/traces`);
    url.searchParams.set("sentry_key", app.publicKey);
    const traceId = crypto.randomUUID().replace(/-/g, "");
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  { traceId, spanId: "a" },
                  { traceId, spanId: "b" },
                ],
              },
            ],
          },
        ],
      }),
    });
    expect(response.status).toBe(413);
  });
});
