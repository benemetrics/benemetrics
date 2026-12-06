/**
 * E2E Test: OTLP/JSON trace ingestion over a real HTTP listener.
 *
 * Posts an OpenTelemetry export batch to `/api/:projectId/otlp/v1/traces`
 * and reads the resulting Sentry transaction back through the events API.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
import {
  mainPayload,
  type StoredEventRecord,
} from "frontend/src/lib/event-view";
let testServer: TestServer;

const hex = (length: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, length);

function span(overrides: Record<string, unknown> = {}) {
  return {
    traceId: hex(32),
    spanId: hex(16),
    name: "GET /api/orders",
    kind: 2,
    startTimeUnixNano: "1700000000000000000",
    endTimeUnixNano: "1700000000150000000",
    attributes: [],
    ...overrides,
  };
}

function otlpBatch(...spans: Record<string, unknown>[]) {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "checkout" } },
          ],
        },
        scopeSpans: [{ scope: { name: "test", version: "1.0.0" }, spans }],
      },
    ],
  };
}

function postOtlp(payload: unknown): Promise<Response> {
  return fetch(
    `${testServer.baseUrl}/api/1/otlp/v1/traces?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
}

async function readEvent(eventId: string): Promise<Record<string, any>> {
  return waitFor(
    async () => {
      const response = await fetch(
        `${testServer.baseUrl}/api/apps/${testServer.appId}/events/${eventId}`,
        { headers: ADMIN_HEADERS },
      );
      return response.status === 200
        ? (mainPayload(
            ((await response.json()) as StoredEventRecord).envelopeItems,
          ) as Record<string, any>)
        : null;
    },
    (event) => event !== null,
    20000,
  ) as Promise<Record<string, any>>;
}

describe("OTLP ingestion", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("stores a trace batch as a transaction with its child spans", async () => {
    const traceId = hex(32);
    const rootSpanId = hex(16);
    const childSpanId = hex(16);
    const root = span({ traceId, spanId: rootSpanId });
    const child = span({
      traceId,
      spanId: childSpanId,
      parentSpanId: rootSpanId,
      name: "SELECT orders",
      kind: 3,
      startTimeUnixNano: "1700000000010000000",
      endTimeUnixNano: "1700000000050000000",
    });

    const response = await postOtlp(otlpBatch(root, child));
    expect(response.status).toBe(200);
    expect((await response.json()) as { ids: string[] }).toEqual({
      ids: [rootSpanId],
    });

    const event = await readEvent(rootSpanId);
    expect(event.transaction).toBe("GET /api/orders");
    expect(event.trace_id).toBe(traceId);
    expect(event.contexts.trace.trace_id).toBe(traceId);
    expect(event.spans).toHaveLength(1);
    expect(event.spans[0].name).toBe("SELECT orders");
    expect(event.spans[0].parent_span_id).toBe(rootSpanId);
    expect(event.tags["service.name"]).toBe("checkout");
  }, 40000);

  it("converts error status and measurements", async () => {
    const failing = span({
      name: "POST /api/payments",
      attributes: [
        { key: "sentry.measurement.duration", value: { doubleValue: 150 } },
        { key: "http.status_code", value: { intValue: "500" } },
      ],
      status: { code: 2, message: "internal error" },
      endTimeUnixNano: "1700000000200000000",
    });
    const spanId = failing.spanId as string;

    expect((await postOtlp(otlpBatch(failing))).status).toBe(200);

    const event = await readEvent(spanId);
    expect(event.status).toBe("error");
    expect(event.measurements.duration.value).toBe(150);
    expect(event.tags["http.status_code"]).toBe("500");
    expect(event.contexts.trace.status).toBe("error");
  }, 40000);

  it("stores every root span of a batch as its own transaction", async () => {
    const first = span({ name: "GET /api/first" });
    const second = span({ name: "GET /api/second" });
    const response = await postOtlp(otlpBatch(first, second));
    expect(response.status).toBe(200);
    expect(((await response.json()) as { ids: string[] }).ids.sort()).toEqual(
      [first.spanId as string, second.spanId as string].sort(),
    );
    expect((await readEvent(first.spanId as string)).transaction).toBe(
      "GET /api/first",
    );
    expect((await readEvent(second.spanId as string)).transaction).toBe(
      "GET /api/second",
    );
  }, 40000);

  it("rejects a request with an unknown DSN key", async () => {
    const response = await fetch(
      `${testServer.baseUrl}/api/1/otlp/v1/traces?sentry_key=${"0".repeat(32)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(otlpBatch(span())),
      },
    );
    expect(response.status).toBe(401);
  }, 30000);

  it("rejects a request without the DSN key", async () => {
    const response = await fetch(`${testServer.baseUrl}/api/1/otlp/v1/traces`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(otlpBatch(span())),
    });
    expect(response.status).toBe(401);
  }, 30000);

  it("rejects a non-OTLP payload", async () => {
    expect((await postOtlp({ foo: "bar" })).status).toBe(400);
  }, 30000);

  it("rejects protobuf-encoded payloads", async () => {
    const response = await fetch(
      `${testServer.baseUrl}/api/1/otlp/v1/traces?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-protobuf" },
        body: "0a120a08011200",
      },
    );
    expect(response.status).toBe(400);
  }, 30000);
});
