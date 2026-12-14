/**
 * E2E Test: Release Tracking
 *
 * SDK events, transactions and sessions carry the configured release; the
 * releases API summarizes it from what was ingested.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  waitFor,
  waitForEventListItem,
  type TestServer,
  makeApiRequest,
  initSentryForTest,
  makeEventWaiters,
} from "./test-helpers";
const RELEASE = "2.3.1-abc123";
const api = makeApiRequest(() => testServer.baseUrl);
const { waitForEvent } = makeEventWaiters<any>(
  () => testServer.baseUrl,
  () => testServer.appId,
);
let testServer: TestServer;

interface ReleaseSummary {
  version: string;
  issueCount: number;
  sessionCount: number;
}

function releaseSummary(
  predicate: (summary: ReleaseSummary) => boolean,
): Promise<ReleaseSummary | undefined> {
  return waitFor(
    async () =>
      (
        (await (
          await api("GET", `/api/apps/${testServer.appId}/releases`)
        ).json()) as { data: ReleaseSummary[] }
      ).data.find((row) => row.version === RELEASE),
    (summary) => summary !== undefined && predicate(summary),
    15000,
  );
}

beforeAll(async () => {
  testServer = await startTestServer();
  initSentryForTest({ dsn: testServer.dsn, release: RELEASE });
});

afterAll(() => {
  testServer?.stop();
});

describe("Release Tracking", () => {
  it("stores the release and environment on events", async () => {
    const eventId = Sentry.captureException(
      new Error("Error in release 2.3.1"),
    );
    await Sentry.flush(5000);
    const event = await waitForEvent(eventId);
    expect(event.release).toBe(RELEASE);
    expect(event.environment).toBe("test");
  });

  it("summarizes the release's issues", async () => {
    const summary = await releaseSummary((entry) => entry.issueCount > 0);
    expect(summary!.issueCount).toBe(1);
  }, 30000);

  it("counts the release's sessions", async () => {
    // The Bun SDK sends two exited sessions (two sids, verified on its
    // transport) for a start/end pair; each arrives as its own envelope.
    Sentry.startSession();
    Sentry.endSession();
    await Sentry.flush(5000);
    const summary = await releaseSummary((entry) => entry.sessionCount >= 2);
    expect(summary!.sessionCount).toBe(2);
  }, 30000);

  it("stores the release on transactions", async () => {
    Sentry.startInactiveSpan({
      name: "GET /api/health",
      op: "http.server",
    }).end();
    await Sentry.flush(5000);
    const item = await waitForEventListItem(
      testServer.baseUrl,
      (entry) => entry.itemTypes.includes("transaction"),
      10000,
      testServer.appId,
    );
    expect((await waitForEvent(item.id)).release).toBe(RELEASE);
  });
});
