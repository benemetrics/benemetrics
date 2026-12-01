/**
 * E2E Test: the event-retention panel on the settings screen.
 *
 * Drives the form in the real browser and verifies the effect both
 * through the admin API and in the panel's saved-value label.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  ADMIN_JWT,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
import { clickText, setControlValue, waitForTextInUI } from "./ui-helpers";

let testServer: TestServer;
let view: Bun.WebView;

async function ttl(): Promise<{ amount: number; unit: string } | null> {
  const response = await fetch(
    `${testServer.baseUrl}/api/settings/events-ttl`,
    { headers: ADMIN_HEADERS },
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    events: { interval: { amount: number; unit: string } | null };
  };
  return body.events.interval;
}

describe("Settings retention UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    // Start from a known state and restore the default afterwards: the
    // ClickHouse tables are shared with the backend suite.
    await fetch(`${testServer.baseUrl}/api/settings/events-ttl`, {
      method: "PUT",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ amount: 0, unit: "month" }),
    });
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
    await view.navigate(`${testServer.baseUrl}/settings/retention`);
    await waitForTextInUI(view, "Events retention");
  }, 40000);

  afterAll(async () => {
    await view?.close();
    // The backend suite expects the default one-month retention.
    await fetch(`${testServer.baseUrl}/api/settings/events-ttl`, {
      method: "PUT",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ amount: 1, unit: "month" }),
    });
    testServer?.stop();
  });

  it("starts with no retention", async () => {
    await waitForTextInUI(view, "No TTL");
    expect(await ttl()).toBeNull();
  }, 30000);

  it("applies a TTL through the form", async () => {
    expect(await setControlValue(view, 'input[type="number"]', "2")).toBe(true);
    expect(await setControlValue(view, "select", "week")).toBe(true);
    await Bun.sleep(300);
    expect(await clickText(view, "Save TTL")).toBe(true);

    const interval = await waitFor(
      () => ttl(),
      (value) => value !== null,
      20000,
    );
    expect(interval).toEqual({ amount: 2, unit: "week" });
    // …and the panel shows the saved value.
    await waitForTextInUI(view, "2 weeks");
  }, 40000);

  it("removes the TTL with 0", async () => {
    expect(await setControlValue(view, 'input[type="number"]', "0")).toBe(true);
    await Bun.sleep(300);
    expect(await clickText(view, "Save TTL")).toBe(true);

    const interval = await waitFor(
      () => ttl(),
      (value) => value === null,
      20000,
    );
    expect(interval).toBeNull();
    await waitForTextInUI(view, "No TTL");
  }, 40000);
});
