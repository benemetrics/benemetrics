/**
 * E2E Test: Official Sentry SDK against an app DSN
 *
 * The DSN `http://<publicKey>@<host>/1` built from the app the admin API
 * creates is accepted by the official SDK as-is, and its events are
 * ingested for that app.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  initSentryForTest,
  makeEventWaiters,
  startTestServer,
  type TestServer,
} from "./test-helpers";
let testServer: TestServer;
const { waitForEvent } = makeEventWaiters<any>(
  () => testServer.baseUrl,
  () => testServer.appId,
);

beforeAll(async () => {
  testServer = await startTestServer();
  initSentryForTest({ dsn: testServer.dsn, release: "e2e-sdk-dsn" });
});

afterAll(async () => {
  await Sentry.flush(2000);
  testServer?.stop();
});

describe("Official Sentry SDK connects with the app DSN", () => {
  it("parses the DSN into the app key and the server", () => {
    const server = new URL(testServer.baseUrl);
    expect(Sentry.getClient()?.getDsn()).toMatchObject({
      projectId: "1",
      publicKey: testServer.publicKey,
      host: server.hostname,
      port: server.port,
    });
  });

  it("ingests an event captured through the DSN", async () => {
    const eventId = Sentry.captureException(
      new Error("Captured via the app DSN"),
    );
    await Sentry.flush(5000);
    const event = await waitForEvent(eventId);
    expect(event.exception.values[0].value).toBe("Captured via the app DSN");
  });
});
