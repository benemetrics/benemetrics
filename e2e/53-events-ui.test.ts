/**
 * E2E Test: the events list in the real UI.
 *
 * Ingests an error and a transaction through the SDK, waits for both to be
 * stored, then asserts the route-scoped events screen renders them and that
 * the level filter narrows the list.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  initSentryForTest,
  primeSession,
  startTestServer,
  waitForEventListItem,
  type TestServer,
} from "./test-helpers";
import {
  bodyText,
  clickText,
  waitForTextGone,
  waitForTextInUI,
} from "./ui-helpers";

const ERROR_MESSAGE = `Events UI error ${Date.now()}`;
const TRANSACTION_NAME = `GET /events-ui-${Date.now()}`;

let testServer: TestServer;
let view: Bun.WebView;
let eventsUrl = "";

describe("Events list UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    eventsUrl = `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}/events`;

    initSentryForTest({ dsn: testServer.dsn, release: "e2e-events-ui" });

    Sentry.captureMessage(ERROR_MESSAGE, { level: "error" });
    await Sentry.startSpanManual(
      { name: TRANSACTION_NAME, op: "http.server" },
      async (span) => {
        span.end();
      },
    );
    await Sentry.flush(5000);

    // The events screen fetches once on mount: wait for both rows first.
    await waitForEventListItem(
      testServer.baseUrl,
      (item) =>
        (item as { event?: { message?: string } }).event?.message ===
        ERROR_MESSAGE,
      20000,
      testServer.appId,
    );
    await waitForEventListItem(
      testServer.baseUrl,
      (item) => item.itemTypes.includes("transaction"),
      20000,
      testServer.appId,
    );

    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
    await view.navigate(eventsUrl);
    await waitForTextInUI(view, ERROR_MESSAGE);
  }, 60000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("lists the ingested error and transaction", async () => {
    const body = await bodyText(view);
    expect(body).toContain(ERROR_MESSAGE);
    expect(body).toContain(TRANSACTION_NAME);
  }, 30000);

  it("narrows the list with the level filter", async () => {
    expect(await clickText(view, "error")).toBe(true);
    // The transaction row is filtered out; the error stays.
    expect(await waitForTextGone(view, TRANSACTION_NAME)).toBe(true);
    expect(await bodyText(view)).toContain(ERROR_MESSAGE);

    expect(await clickText(view, "all")).toBe(true);
    await waitForTextInUI(view, TRANSACTION_NAME);
  }, 30000);
});
