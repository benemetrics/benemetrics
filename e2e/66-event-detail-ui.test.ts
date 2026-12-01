/**
 * E2E Test: the event detail route.
 *
 * A stored event renders its level, id and title; an unknown event id
 * renders the 404 page.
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

let testServer: TestServer;
let view: Bun.WebView;
let eventId = "";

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
    await waitForEventListItem(
      testServer.baseUrl,
      (item) => item.id === eventId,
      20000,
      testServer.appId,
    );

    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  }, 60000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("renders the level, id and title of a stored event", async () => {
    await view.navigate(eventUrl(eventId));
    await waitForTextInUI(view, MESSAGE);
    expect(
      await view.evaluate(`document.querySelector(".panel h1")?.textContent`),
    ).toBe(MESSAGE);
    const header = String(
      await view.evaluate(
        `document.querySelector(".panel h1")?.previousElementSibling?.textContent`,
      ),
    );
    expect(header).toContain("warning");
    expect(header).toContain(eventId);
  }, 30000);

  it("renders the 404 page for an unknown event", async () => {
    await view.navigate(eventUrl(crypto.randomUUID()));
    await waitForTextInUI(view, "The page doesn't exist.");
  }, 30000);
});
