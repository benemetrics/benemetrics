/**
 * E2E Test: the event detail route.
 *
 * An event that belongs to an issue opens the issue page with that event
 * selected; an event with no issue (a transaction) renders its level, id and
 * title on its own page; an unknown event id renders the 404 page.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  primeSession,
  startTestServer,
  waitForEventListItem,
  type TestServer,
} from "./test-helpers";
import { waitForTextInUI } from "./ui-helpers";

const MESSAGE = `Event detail ${Date.now()}`;
const TRANSACTION_NAME = `GET /event-detail-${Date.now()}`;

let testServer: TestServer;
let view: Bun.WebView;
let eventId = "";
let transactionId = "";

function eventUrl(id: string): string {
  return `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}/events/${id}`;
}

describe("Event detail UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    eventId = crypto.randomUUID();
    const response = await fetch(
      `${testServer.baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: eventId,
          level: "warning",
          message: MESSAGE,
          environment: "test",
        }),
      },
    );
    expect(response.status).toBe(200);

    transactionId = crypto.randomUUID().replaceAll("-", "");
    const end = Date.now() / 1000;
    const traceId = crypto.randomUUID().replaceAll("-", "");
    const transaction = {
      type: "transaction",
      event_id: transactionId,
      transaction: TRANSACTION_NAME,
      start_timestamp: end - 0.1,
      timestamp: end,
      contexts: {
        trace: { trace_id: traceId, span_id: traceId.slice(0, 16), op: "http.server" },
      },
    };
    const envelope = await fetch(`${testServer.baseUrl}/api/1/envelope/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_key=${encodeURIComponent(testServer.publicKey)}, sentry_version=7`,
      },
      body: `${[
        JSON.stringify({ event_id: transactionId }),
        JSON.stringify({ type: "transaction" }),
        JSON.stringify(transaction),
      ].join("\n")}\n`,
    });
    expect(envelope.status).toBe(200);

    for (const id of [eventId, transactionId]) {
      await waitForEventListItem(
        testServer.baseUrl,
        (item) => item.id === id,
        20000,
        testServer.appId,
      );
    }

    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  }, 60000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("opens the issue page of an event that belongs to an issue, with the event selected", async () => {
    await view.navigate(eventUrl(eventId));
    await waitForTextInUI(view, `event ${eventId.slice(0, 10)}`);
    const location = new URL(String(await view.evaluate(`location.href`)));
    expect(location.pathname).toContain(
      `/projects/${testServer.projectId}/apps/${testServer.appId}/issues/`,
    );
    expect(location.searchParams.get("event")).toBe(eventId);
    await waitForTextInUI(view, MESSAGE);
  }, 30000);

  it("renders the level, id and title of an event with no issue", async () => {
    await view.navigate(eventUrl(transactionId));
    await waitForTextInUI(view, TRANSACTION_NAME);
    expect(
      await view.evaluate(`document.querySelector(".panel h2")?.textContent`),
    ).toBe(TRANSACTION_NAME);
    const header = String(
      await view.evaluate(
        `document.querySelector(".panel h2")?.previousElementSibling?.textContent`,
      ),
    );
    expect(header).toContain("info");
    expect(header).toContain(transactionId);
  }, 30000);

  it("renders the 404 page for an unknown event", async () => {
    await view.navigate(eventUrl(crypto.randomUUID()));
    await waitForTextInUI(view, "The page doesn't exist.");
  }, 30000);
});
