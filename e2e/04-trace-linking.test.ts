/**
 * E2E Test: Trace linking
 *
 * An error captured inside an active span is stored with that span's
 * trace context, which links it to the stored transaction.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  waitForEventListItem,
  type TestServer,
  initSentryForTest,
  makeEventWaiters,
} from "./test-helpers";
let testServer: TestServer;
const { waitForEvent } = makeEventWaiters<any>(
  () => testServer.baseUrl,
  () => testServer.appId,
);

beforeAll(async () => {
  testServer = await startTestServer();
  initSentryForTest({ dsn: testServer.dsn });
});

afterAll(() => {
  testServer?.stop();
});

describe("Trace linking", () => {
  it("stores an error captured in a span under the transaction's trace", async () => {
    let errorId = "";
    let traceId = "";
    Sentry.startSpanManual(
      { name: "GET /api/orders/:id", op: "http.server" },
      (span) => {
        traceId = span.spanContext().traceId;
        errorId = Sentry.captureException(new Error("Order lookup failed"));
        span.end();
      },
    );
    await Sentry.flush(5000);

    const error = await waitForEvent(errorId);
    expect(error.contexts.trace.trace_id).toBe(traceId);

    const transaction = await waitForEventListItem<{
      id: string;
      itemTypes: string[];
      transaction?: { trace_id?: string };
    }>(
      testServer.baseUrl,
      (item) =>
        item.itemTypes.includes("transaction") &&
        item.transaction?.trace_id === traceId,
      10000,
      testServer.appId,
    );
    expect((await waitForEvent(transaction.id)).trace_id).toBe(traceId);
  });
});
