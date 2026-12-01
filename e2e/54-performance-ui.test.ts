/**
 * E2E Test: the performance screen in the real UI.
 *
 * Without transaction metrics in the 24h window the screen renders its
 * empty state; once an SDK transaction is ingested it lists it.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  initSentryForTest,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
import { bodyText, waitForTextInUI } from "./ui-helpers";

const TRANSACTION_NAME = `GET /perf-ui-${Date.now()}`;

let testServer: TestServer;
let view: Bun.WebView;
let url = "";

describe("Performance UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    url = `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}/performance`;
    initSentryForTest({ dsn: testServer.dsn, release: "e2e-performance-ui" });
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("shows the empty state when there are no transactions", async () => {
    await view.navigate(url);
    await waitForTextInUI(view, "No transaction metrics in the last 24 hours.");
  }, 30000);

  it("lists an ingested transaction", async () => {
    Sentry.startSpanManual(
      { name: TRANSACTION_NAME, op: "http.server" },
      (span) => span.end(),
    );
    await Sentry.flush(5000);

    // The metrics land asynchronously and the page loads once: reload until
    // the transaction row shows.
    const body = await waitFor(
      async () => {
        await view.navigate(url);
        await waitForTextInUI(view, "Transaction", 10000).catch(() => "");
        return bodyText(view);
      },
      (text) => text.includes(TRANSACTION_NAME),
      30000,
    );
    expect(body).not.toContain("No transaction metrics");
  }, 60000);
});
