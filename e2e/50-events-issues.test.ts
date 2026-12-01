/**
 * E2E Test: Events and issues
 *
 * An error captured by the SDK is tracked as an issue for its app, with
 * the event as its latest occurrence.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  initSentryForTest,
  makeApiRequest,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
const api = makeApiRequest(() => testServer.baseUrl);
let testServer: TestServer;

beforeAll(async () => {
  testServer = await startTestServer();
  initSentryForTest({ dsn: testServer.dsn, release: "e2e-events-issues" });
});

afterAll(() => {
  testServer?.stop();
});

describe("Events and issues", () => {
  it("tracks a captured error as an issue", async () => {
    const eventId = Sentry.captureException(
      new Error("Checkout payment failed"),
      {
        level: "fatal",
      },
    );
    await Sentry.flush(5000);

    const issue = await waitFor(
      async () => {
        const body = (await (
          await api("GET", `/api/apps/${testServer.appId}/issues?limit=10`)
        ).json()) as {
          data: Array<{
            id: string;
            title: string;
            level: string;
            status: string;
            eventCount: number;
            latestEventId: string;
          }>;
        };
        return body.data.find((entry) => entry.latestEventId === eventId);
      },
      (entry) => entry !== undefined,
      20000,
    );
    expect(issue).toMatchObject({
      title: "Error: Checkout payment failed",
      level: "fatal",
      status: "unresolved",
      eventCount: 1,
    });

    const events = (await (
      await api(
        "GET",
        `/api/apps/${testServer.appId}/issues/${issue!.id}/events?limit=10`,
      )
    ).json()) as { data: Array<{ eventId: string }> };
    expect(events.data.map((event) => event.eventId)).toEqual([eventId]);
  });
});
