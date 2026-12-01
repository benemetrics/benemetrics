/**
 * E2E Test: Error Tracking — Full Circle (SDK → Backend → Admin UI)
 *
 * The @sentry/bun SDK captures events against a real listener, and the
 * admin UI served by the same backend renders them in a real headless
 * browser (Bun.WebView): the client can send, the backend can store, and
 * the UI can display.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  ADMIN_JWT,
  initSentryForTest,
  primeSession,
  startTestServer,
  uniq,
  waitFor,
  type TestServer,
} from "./test-helpers";
import { waitForTextInUI } from "./ui-helpers";

let testServer: TestServer;
let view: Bun.WebView;

/**
 * Opens the app's issues page once every marker is listed by the API: the
 * page does not poll, so loading it before the list catches up would show
 * a stale page.
 */
async function showsIssues(...markers: string[]): Promise<void> {
  await Sentry.flush(5000);
  await waitFor(
    async () =>
      (
        await fetch(
          `${testServer.baseUrl}/api/apps/${testServer.appId}/issues?sort=new&limit=100`,
          { headers: ADMIN_HEADERS },
        )
      ).text(),
    (text) => markers.every((marker) => text.includes(marker)),
    20000,
  );
  await view.navigate(
    `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}`,
  );
  for (const marker of markers) await waitForTextInUI(view, marker, 25000);
}

describe("Error Tracking — Full Circle (SDK → Backend → Admin UI)", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    initSentryForTest({ dsn: testServer.dsn, release: "e2e-ui-full-circle" });
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  });

  afterAll(async () => {
    await Sentry.flush(2000);
    await view?.close();
    testServer?.stop();
  });

  it("displays a captured Error", async () => {
    const msg = `e2e-ui-${uniq()}`;
    Sentry.captureException(new Error(msg));
    await showsIssues(msg);
  }, 30000);

  it("displays a captured TypeError with its type", async () => {
    const msg = `e2e-ui-${uniq()}`;
    Sentry.captureException(new TypeError(msg));
    await showsIssues(msg);
    // The row renders the exception type apart from the message.
    await waitForTextInUI(view, "TypeError");
  }, 30000);

  it("displays a captured message", async () => {
    const msg = `e2e-ui-${uniq()}`;
    Sentry.captureMessage(msg, "warning");
    await showsIssues(msg);
  }, 30000);

  it("displays several distinct issues at once", async () => {
    const markers = [uniq(), uniq(), uniq()].map((id) => `e2e-ui-${id}`);
    // Distinct error types and a message: same-type exceptions share a
    // fingerprint and would collapse into one issue.
    Sentry.captureException(new SyntaxError(markers[0]));
    Sentry.captureMessage(markers[1]!, "error");
    Sentry.captureException(new RangeError(markers[2]));
    await showsIssues(...markers);
  }, 30000);
});
