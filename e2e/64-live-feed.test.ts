/**
 * E2E Test: the browser live feed.
 *
 * The SPA subscribes to the app's NATS shard over the WebSocket listener
 * (the auth callout admits the stored credential). This test asserts the
 * feed connects in the real browser and that a newly ingested event makes
 * the issue list update in place, without navigating.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
import { waitForTextInUI } from "./ui-helpers";

const MESSAGE = `Live feed issue ${Date.now()}`;

let testServer: TestServer;
let view: Bun.WebView;
let issuesUrl = "";

describe("Live feed UI", () => {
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

  it("connects the live feed in the browser", async () => {
    // The issue list shows a "live" pill once the feed is subscribed.
    await waitFor(
      async () =>
        view.evaluate(`Array.from(document.querySelectorAll("span"))
          .some((el) => el.textContent?.trim() === "live")`),
      (connected) => connected === true,
      20000,
    );
  }, 30000);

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
