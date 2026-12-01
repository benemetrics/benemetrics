/**
 * API Test: event detail read (`GET /api/apps/:appId/events/:eventId`).
 *
 * - The nested `:eventId` param survives the `/:appId` group schema.
 * - A transaction item gets its trace context hoisted like an event item.
 */

import { describe, it, expect } from "bun:test";
import {
  handleFetch,
  startTestApp,
  TEST_ORIGIN,
  waitForApiGet,
} from "./test-helpers";

describe("Event detail", () => {
  it("returns a transaction with its trace context hoisted", async () => {
    const app = await startTestApp();
    const eventId = crypto.randomUUID().replaceAll("-", "");
    const traceId = crypto.randomUUID().replaceAll("-", "");
    const envelope = [
      { event_id: eventId },
      { type: "transaction" },
      {
        event_id: eventId,
        type: "transaction",
        transaction: "GET /users/:id",
        start_timestamp: 1_700_000_000,
        timestamp: 1_700_000_001,
        contexts: {
          trace: { trace_id: traceId, span_id: "a".repeat(16), status: "ok" },
        },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n");

    const ingested = await handleFetch(`${TEST_ORIGIN}/api/1/envelope/`, {
      method: "POST",
      headers: { "X-Sentry-Auth": `Sentry sentry_key=${app.publicKey}` },
      body: envelope,
    });
    expect(ingested.status).toBe(200);

    const detail = await waitForApiGet<Record<string, unknown>>(
      `/api/apps/${app.appId}/events/${eventId}`,
    );
    expect(detail).toMatchObject({
      transaction: "GET /users/:id",
      trace_id: traceId,
      status: "ok",
    });
  });
});
