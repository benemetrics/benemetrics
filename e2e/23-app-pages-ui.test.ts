/**
 * E2E Test: app pages in the real UI.
 *
 * The SPA is route-scoped, so each page is opened by its URL:
 *   - App index: the source-map upload token prefix
 *   - Releases: the release ingested for the app
 *
 * (The alert-rule list is driven by 72-alerts-ui-actions.)
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  primeSession,
  makeApiRequest,
  startTestServer,
  type TestServer,
  waitFor,
} from "./test-helpers";
import { waitForTextInUI } from "./ui-helpers";
const RELEASE_VERSION = `app-pages-ui@${Date.now()}`;

let testServer: TestServer;
let view: Bun.WebView;
let appUrl = "";
let tokenPrefix = "";
const adminRequest = makeApiRequest(() => testServer.baseUrl);

describe("App pages UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    appUrl = `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}`;

    const rotated = await adminRequest(
      "POST",
      `/api/apps/${testServer.appId}/source-map-token/rotate`,
    );
    expect(rotated.status).toBe(200);
    tokenPrefix = ((await rotated.json()) as { tokenPrefix: string })
      .tokenPrefix;

    // Releases come from ingestion: one event carrying the version.
    const ingested = await fetch(
      `${testServer.baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: crypto.randomUUID(),
          release: RELEASE_VERSION,
          message: "release marker",
        }),
      },
    );
    expect(ingested.status).toBe(200);

    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("renders the app's source-map token prefix in the Settings tab", async () => {
    await view.navigate(`${appUrl}/settings`);
    await waitForTextInUI(view, tokenPrefix);
  }, 30000);

  it("renders the Releases page with the ingested release", async () => {
    // The page loads once: wait until the release is listed first.
    await waitFor(
      async () =>
        (
          await adminRequest("GET", `/api/apps/${testServer.appId}/releases`)
        ).text(),
      (text) => text.includes(RELEASE_VERSION),
      20000,
    );
    await view.navigate(`${appUrl}/releases`);
    await waitForTextInUI(view, RELEASE_VERSION);
  }, 30000);
});
