/**
 * E2E Test: Performance Monitoring
 *
 * SDK transactions are ingested and read back with their trace, child
 * spans, measurements, span data and status.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  waitForEventListItem,
  type TestServer,
  makeEventWaiters,
  initSentryForTest,
} from "./test-helpers";
let testServer: TestServer;
const { waitForEvent } = makeEventWaiters<any>(
  () => testServer.baseUrl,
  () => testServer.appId,
);

/** Flushes the SDK and reads back the transaction stored under `name`. */
async function storedTransaction(name: string): Promise<any> {
  await Sentry.flush(5000);
  const item = await waitForEventListItem<{
    id: string;
    itemTypes: string[];
    transaction?: { transaction?: string };
  }>(
    testServer.baseUrl,
    (entry) =>
      entry.itemTypes.includes("transaction") &&
      entry.transaction?.transaction === name,
    15000,
    testServer.appId,
  );
  return waitForEvent(item.id);
}

beforeAll(async () => {
  testServer = await startTestServer();
  initSentryForTest({ dsn: testServer.dsn });
});

afterAll(() => {
  testServer?.stop();
});

describe("Performance Monitoring", () => {
  it("stores a transaction with its trace id", async () => {
    let traceId = "";
    Sentry.startSpanManual(
      { name: "GET /api/users/:id", op: "http.server" },
      (span) => {
        traceId = span.spanContext().traceId;
        span.end();
      },
    );
    const transaction = await storedTransaction("GET /api/users/:id");
    expect(transaction.trace_id).toBe(traceId);
  });

  it("stores the child spans", async () => {
    await Sentry.startSpanManual(
      { name: "POST /api/orders", op: "http.server" },
      async (parentSpan) => {
        for (const [name, op] of [
          ["INSERT INTO orders ...", "db.query"],
          ["SET order:123", "cache.redis"],
        ] as const) {
          const child = Sentry.startInactiveSpan({ name, op, parentSpan });
          await Bun.sleep(3);
          child.end();
        }
        parentSpan.end();
      },
    );
    const transaction = await storedTransaction("POST /api/orders");
    expect(
      transaction.spans
        .map((span: { description: string }) => span.description)
        .sort(),
    ).toEqual(["INSERT INTO orders ...", "SET order:123"]);
  });

  it("stores measurements", async () => {
    Sentry.startSpanManual(
      { name: "GET /dashboard", op: "http.server" },
      (span) => {
        Sentry.setMeasurement("lcp", 2100.8, "millisecond");
        Sentry.setMeasurement("cls", 0.05, "");
        span.end();
      },
    );
    const transaction = await storedTransaction("GET /dashboard");
    expect(transaction.measurements.lcp.value).toBe(2100.8);
    expect(transaction.measurements.cls.value).toBe(0.05);
  });

  it("stores span attributes as trace data", async () => {
    Sentry.startSpanManual(
      { name: "GET /api/products", op: "http.server" },
      (span) => {
        span.setAttribute("service", "catalog");
        span.setAttribute("cache.hit", true);
        span.end();
      },
    );
    const transaction = await storedTransaction("GET /api/products");
    expect(transaction.contexts.trace.data).toMatchObject({
      service: "catalog",
      "cache.hit": true,
    });
  });

  it("stores the error status", async () => {
    Sentry.startSpanManual(
      { name: "GET /api/failing", op: "http.server" },
      (span) => {
        span.setStatus({ code: 2, message: "internal_error" });
        span.end();
      },
    );
    const transaction = await storedTransaction("GET /api/failing");
    expect(transaction.status).toBe("internal_error");
  });

  it("continues the trace from incoming headers", async () => {
    Sentry.continueTrace(
      {
        sentryTrace: "0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-1",
        baggage: "",
      },
      () =>
        Sentry.startSpanManual(
          { name: "GET /api/continued", op: "http.server" },
          (span) => span.end(),
        ),
    );
    const transaction = await storedTransaction("GET /api/continued");
    expect(transaction.trace_id).toBe("0af7651916cd43dd8448eb211c80319c");
  });
});
