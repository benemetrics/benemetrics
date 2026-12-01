/**
 * E2E Test: User feedback and cron check-ins
 *
 * Envelopes whose only item is a feedback or a check-in are stored and
 * read back by their own id.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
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

describe("User feedback and check-ins", () => {
  it("stores user feedback", async () => {
    const eventId = Sentry.captureFeedback({
      name: "John Doe",
      email: "john@example.com",
      message: "The checkout page crashed when I clicked pay",
    });
    await Sentry.flush(5000);

    const feedback = await waitForEvent(eventId);
    expect(feedback.contexts.feedback).toMatchObject({
      name: "John Doe",
      contact_email: "john@example.com",
      message: "The checkout page crashed when I clicked pay",
    });
  });

  it("stores a check-in under its check-in id", async () => {
    const checkInId = Sentry.captureCheckIn({
      monitorSlug: "nightly-backup",
      status: "ok",
      duration: 300,
    });
    await Sentry.flush(5000);

    const checkIn = await waitForEvent(checkInId);
    expect(checkIn).toMatchObject({
      check_in_id: checkInId,
      monitor_slug: "nightly-backup",
      status: "ok",
      duration: 300,
    });
  });
});
