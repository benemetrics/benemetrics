/**
 * API Test: event detail read (`GET /api/apps/:appId/events/:eventId`).
 *
 * - The nested `:eventId` param survives the `/:appId` group schema.
 * - A transaction item gets its trace context hoisted like an event item.
 * - Event ids come from the client: two apps of one project sharing an id
 *   each read their own event.
 */

import { describe, it, expect } from "bun:test";
import {
  ADMIN_HEADERS,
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

  it("reads the app's own event when another app shares its id", async () => {
    const first = await startTestApp();
    const created = await handleFetch(
      `${TEST_ORIGIN}/api/projects/${first.projectId}/apps`,
      {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({ name: "Second", platform: "frontend" }),
      },
    );
    const second = (await created.json()) as { id: string; publicKey: string };
    const eventId = crypto.randomUUID().replaceAll("-", "");
    for (const [publicKey, message] of [
      [first.publicKey, "from first"],
      [second.publicKey, "from second"],
    ] as const) {
      const response = await handleFetch(`${TEST_ORIGIN}/api/1/store/`, {
        method: "POST",
        headers: { "X-Sentry-Auth": `Sentry sentry_key=${publicKey}` },
        body: JSON.stringify({ event_id: eventId, message }),
      });
      expect(response.status).toBe(200);
    }

    for (const [appId, message] of [
      [first.appId, "from first"],
      [second.id, "from second"],
    ] as const) {
      const detail = await waitForApiGet<{ message: unknown }>(
        `/api/apps/${appId}/events/${eventId}`,
      );
      expect(JSON.stringify(detail.message)).toContain(message);
    }
  });
});
