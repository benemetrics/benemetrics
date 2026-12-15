/**
 * E2E Test: the code of the other routes is fetched in the background.
 *
 * Once the first page has hydrated and the browser is idle, every route's
 * chunk is requested, so opening one later waits for no download. The
 * browser's resource timeline shows the chunk of a route that was never
 * opened.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";

let testServer: TestServer;
let view: Bun.WebView;

describe("Route prefetch", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("requests the chunk of a route nobody opened", async () => {
    await view.navigate(`${testServer.baseUrl}/overview`);
    const chunks = await waitFor(
      async () =>
        JSON.parse(
          (await view.evaluate(
            `JSON.stringify(performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname))`,
          )) as string,
        ) as string[],
      (paths) => paths.some((path) => path.includes("settings.jobs")),
      15000,
    );
    expect(chunks.some((path) => path.includes("settings.jobs"))).toBe(true);
  }, 30000);
});
