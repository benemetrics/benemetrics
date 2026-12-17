/**
 * E2E Test: a page loads its data once.
 *
 * After the server-rendered page hydrates, its routes must stay mounted: a
 * remount would run every route's effects again and send each API request
 * twice. The browser's own resource timeline counts the requests.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  primeSession,
  startTestServer,
  type TestServer,
} from "./test-helpers";
import { waitForTextInUI } from "./ui-helpers";

let testServer: TestServer;
let view: Bun.WebView;

async function apiCalls(): Promise<Record<string, number>> {
  const names = (await view.evaluate(
    `JSON.stringify(performance.getEntriesByType("resource").map((entry) => entry.name))`,
  )) as string;
  const counts: Record<string, number> = {};
  for (const name of JSON.parse(names) as string[]) {
    const url = new URL(name);
    if (!url.pathname.startsWith("/api/")) continue;
    const key = `${url.pathname}?metric=${url.searchParams.get("metric") ?? ""}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

describe("Page loads once", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("sends each of the performance page's requests once", async () => {
    await view.navigate(
      `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}/performance`,
    );
    await waitForTextInUI(
      view,
      "No transaction metrics in the last 24 hours.",
      30000,
    );
    await Bun.sleep(1500);

    const calls = await apiCalls();
    expect(
      calls[`/api/apps/${testServer.appId}/metrics/breakdown?metric=duration`],
    ).toBe(1);
    expect(Math.max(...Object.values(calls))).toBe(1);
  }, 60000);

  it("sends each of the flags page's requests once", async () => {
    await view.navigate(
      `${testServer.baseUrl}/projects/${testServer.projectId}/flags`,
    );
    await waitForTextInUI(view, "Feature flags", 30000);
    await Bun.sleep(1500);

    expect(Math.max(...Object.values(await apiCalls()))).toBe(1);
  }, 60000);
});
