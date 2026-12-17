/**
 * E2E Test: live issues in the browser.
 *
 * The issues page reads the app's live issue stream
 * (`GET /api/apps/:appId/issues/live`, JSON lines). This test asserts that a
 * newly ingested event makes the issue list update in place, without
 * navigating.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  primeSession,
  startTestServer,
  type TestServer,
} from "./test-helpers";
import { waitForTextInUI } from "./ui-helpers";

const MESSAGE = `Live issue ${Date.now()}`;

let testServer: TestServer;
let view: Bun.WebView;
let issuesUrl = "";

describe("Live issues UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    issuesUrl = `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}`;

    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
    await view.navigate(issuesUrl);
    await waitForTextInUI(view, "Issues");
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("adds a newly ingested issue without navigating", async () => {
    const response = await fetch(
      `${testServer.baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: crypto.randomUUID(),
          level: "error",
          message: MESSAGE,
          environment: "test",
        }),
      },
    );
    expect(response.status).toBe(200);

    await waitForTextInUI(view, MESSAGE, 30000);
    expect(await view.evaluate("window.location.href")).toBe(issuesUrl);
  }, 40000);
});
