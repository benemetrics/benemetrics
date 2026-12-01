/**
 * E2E Test: Prometheus pull ingestion over a real HTTP listener.
 *
 * Serves a static exposition fixture, saves it as the app's scrape target
 * via `PUT /api/apps/:appId/scrape-config`, and reads the scraped samples
 * back through the metrics series API.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
import { redis } from "bun";
import { scrapeDueTargets } from "../backend/domain/prometheus";

let testServer: TestServer;
let fixture: ReturnType<typeof Bun.serve>;
let fixtureUrl = "";

const EXPOSITION = [
  "# HELP checkout_orders_total Total orders.",
  "# TYPE checkout_orders_total counter",
  'checkout_orders_total{route="/pay"} 42',
  "# TYPE checkout_temp_celsius gauge",
  'checkout_temp_celsius{room="a"} 23.5',
  "",
].join("\n");

interface SeriesPage {
  metric: string;
  unit: string;
  points: Array<{ count: number; mean: number }>;
}

/** Polls an app's series for `metric` until it has points. */
function series(appId: string, metric: string): Promise<SeriesPage> {
  return waitFor(
    async () =>
      (await (
        await fetch(
          `${testServer.baseUrl}/api/metrics/series?metric=${metric}&appId=${appId}&stepSeconds=60`,
          { headers: ADMIN_HEADERS },
        )
      ).json()) as SeriesPage,
    (page) => page.points?.length > 0,
    20000,
  );
}

describe("Prometheus scrape ingestion", () => {
  beforeAll(async () => {
    testServer = await startTestServer("service");
    fixture = Bun.serve({
      port: 0,
      fetch: (request) => {
        const path = new URL(request.url).pathname;
        // Streamed (no Content-Length): ~6 MB of other series, then the one
        // the target's prefix selects.
        if (path === "/big")
          return new Response(
            new ReadableStream({
              start(controller) {
                const noise = new TextEncoder().encode(
                  "noise_metric_total 1\n".repeat(10_000),
                );
                for (let i = 0; i < 30; i += 1) controller.enqueue(noise);
                controller.enqueue(
                  new TextEncoder().encode("checkout_big_total 7\n"),
                );
                controller.close();
              },
            }),
          );
        // A body that never sends a newline.
        if (path === "/endless")
          return new Response(
            new ReadableStream({
              pull(controller) {
                controller.enqueue(
                  new TextEncoder().encode("a".repeat(65_536)),
                );
              },
            }),
          );
        return new Response(EXPOSITION, {
          headers: { "Content-Type": "text/plain; version=0.0.4" },
        });
      },
    });
    fixtureUrl = `http://localhost:${fixture.port}/metrics`;
  }, 30000);

  afterAll(() => {
    fixture?.stop();
    testServer?.stop();
  });

  it("saves the scrape target", async () => {
    const response = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/scrape-config`,
      {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          url: fixtureUrl,
          frequency: 60,
          prefixes: [],
        }),
      },
    );
    expect(response.status).toBe(200);
    const saved = (await response.json()) as { scrapeConfig: unknown };
    expect(saved.scrapeConfig).toMatchObject({
      url: fixtureUrl,
      frequency: 60,
    });
  }, 30000);

  it("rejects a non-http scrape URL or a missing frequency", async () => {
    const badUrl = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/scrape-config`,
      {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          url: "ftp://example.com/metrics",
          frequency: 60,
        }),
      },
    );
    expect(badUrl.status).toBe(400);
    const noFrequency = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/scrape-config`,
      {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({ url: fixtureUrl }),
      },
    );
    expect(noFrequency.status).toBe(400);
  }, 30000);

  it("scrapes the fixture into the metrics series", async () => {
    // The listen callback (which starts the sweeper in production) does not
    // run for imported apps, so trigger the sweep directly like the
    // alerting pipeline test triggers evaluation.
    await scrapeDueTargets();
    const orders = await series(testServer.appId, "checkout_orders_total");
    expect(orders.points[0]?.mean).toBe(42);
    expect(orders.unit).toBe("none");
    expect(
      (await series(testServer.appId, "checkout_temp_celsius")).points[0]?.mean,
    ).toBe(23.5);
  }, 40000);

  it("keeps only the metrics matching the target's prefixes", async () => {
    const created = await fetch(
      `${testServer.baseUrl}/api/projects/${testServer.projectId}/apps`,
      {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({ name: "Prefixed scrape", platform: "service" }),
      },
    );
    const appId = ((await created.json()) as { id: string }).id;
    const saved = await fetch(
      `${testServer.baseUrl}/api/apps/${appId}/scrape-config`,
      {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          url: fixtureUrl,
          frequency: 60,
          prefixes: ["checkout_orders"],
        }),
      },
    );
    expect(saved.status).toBe(200);

    // The earlier sweep still holds the sweeper lock.
    await redis.del("metrics:scraper:lock");
    await scrapeDueTargets();
    expect((await series(appId, "checkout_orders_total")).points[0]?.mean).toBe(
      42,
    );
    const temp = await fetch(
      `${testServer.baseUrl}/api/metrics/series?metric=checkout_temp_celsius&appId=${appId}&stepSeconds=60`,
      { headers: ADMIN_HEADERS },
    );
    expect(((await temp.json()) as SeriesPage).points).toEqual([]);
  }, 40000);

  /** A fresh service app scraping `path` on the fixture with `prefixes`. */
  async function scrapedApp(path: string, prefixes: string[]): Promise<string> {
    const created = await fetch(
      `${testServer.baseUrl}/api/projects/${testServer.projectId}/apps`,
      {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({ name: `Scrape ${path}`, platform: "service" }),
      },
    );
    const appId = ((await created.json()) as { id: string }).id;
    const saved = await fetch(
      `${testServer.baseUrl}/api/apps/${appId}/scrape-config`,
      {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          url: `http://localhost:${fixture.port}${path}`,
          frequency: 60,
          prefixes,
        }),
      },
    );
    expect(saved.status).toBe(200);
    return appId;
  }

  it("streams an exporter larger than any byte cap and keeps the selected series", async () => {
    const appId = await scrapedApp("/big", ["checkout_big"]);
    await redis.del("metrics:scraper:lock");
    await scrapeDueTargets();
    expect((await series(appId, "checkout_big_total")).points[0]?.mean).toBe(7);
  }, 40000);

  it("abandons a body with no line breaks instead of buffering it", async () => {
    await scrapedApp("/endless", []);
    await redis.del("metrics:scraper:lock");
    const started = Date.now();
    await scrapeDueTargets();
    // The 64 KiB line limit ends the read long before the 5 s timeout.
    expect(Date.now() - started).toBeLessThan(4000);
  }, 40000);
});
