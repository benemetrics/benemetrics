/**
 * E2E Test: Error Tracking
 *
 * The official SDK captures errors against a real listener; the stored
 * events keep what the SDK sent, and a custom fingerprint groups events
 * into one issue.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  type TestServer,
  initSentryForTest,
  makeEventWaiters,
  makeApiRequest,
  waitFor,
} from "./test-helpers";
const { waitForEvent } = makeEventWaiters<any>(
  () => testServer.baseUrl,
  () => testServer.appId,
);
const api = makeApiRequest(() => testServer.baseUrl);
let testServer: TestServer;

beforeAll(async () => {
  testServer = await startTestServer();
  initSentryForTest({ dsn: testServer.dsn });
});

afterAll(() => {
  testServer?.stop();
});

async function captured(capture: () => string): Promise<any> {
  const eventId = capture();
  await Sentry.flush(5000);
  const event = await waitForEvent(eventId);
  expect(event.event_id).toBe(eventId);
  return event;
}

describe("Error Tracking", () => {
  it("captures a generic Error", async () => {
    const event = await captured(() =>
      Sentry.captureException(new Error("Test error from 01-error-tracking")),
    );
    expect(event.exception.values[0].value).toBe(
      "Test error from 01-error-tracking",
    );
  });

  it("captures a TypeError with its stack trace", async () => {
    const event = await captured(() => {
      try {
        const obj: any = null;
        obj.nonExistentProperty();
      } catch (e) {
        return Sentry.captureException(e);
      }
      throw new Error("unreachable");
    });
    expect(event.exception.values[0].type).toBe("TypeError");
    expect(event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(
      0,
    );
  });

  it("captures a message with its level", async () => {
    const event = await captured(() =>
      Sentry.captureMessage("Something noteworthy happened", "warning"),
    );
    expect(event.message).toBe("Something noteworthy happened");
    expect(event.level).toBe("warning");
  });

  it("keeps scope user, tags and extra", async () => {
    // A local scope keeps the user/tags out of later tests.
    const event = await captured(() =>
      Sentry.withScope((scope) => {
        scope.setUser({ id: "user-456", email: "test@example.com" });
        scope.setTag("service", "api");
        scope.setExtra("payload", { foo: "bar" });
        return Sentry.captureException(new Error("Scoped error"));
      }),
    );
    expect(event.user).toMatchObject({
      id: "user-456",
      email: "test@example.com",
    });
    expect(event.tags.service).toBe("api");
    expect(event.extra.payload).toEqual({ foo: "bar" });
  });

  it("keeps the request context", async () => {
    const event = await captured(() =>
      Sentry.captureEvent({
        message: "Request error",
        level: "error",
        request: {
          url: "https://api.example.com/orders",
          method: "POST",
          data: { items: [{ id: 1, qty: 2 }] },
        },
      }),
    );
    expect(event.request).toMatchObject({
      url: "https://api.example.com/orders",
      method: "POST",
      data: { items: [{ id: 1, qty: 2 }] },
    });
  });

  it("groups events with the same custom fingerprint into one issue", async () => {
    const fingerprint = ["custom-group", crypto.randomUUID()];
    for (const message of ["First grouped error", "Second grouped error"]) {
      await captured(() =>
        Sentry.captureEvent({ message, fingerprint, level: "error" }),
      );
    }

    const issue = await waitFor(
      async () => {
        const body = (await (
          await api("GET", `/api/apps/${testServer.appId}/issues?limit=100`)
        ).json()) as {
          data: Array<{ fingerprint: string; eventCount: number }>;
        };
        return body.data.find(
          (entry) => entry.fingerprint === fingerprint.join("::"),
        );
      },
      (entry) => entry?.eventCount === 2,
    );
    expect(issue!.eventCount).toBe(2);
  });
});
