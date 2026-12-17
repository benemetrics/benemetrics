import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";

let testServer: TestServer;

const EXPOSITION = [
  "# HELP checkout_orders_total Total orders.",
  "# TYPE checkout_orders_total counter",
  'checkout_orders_total{route="/pay"} 42',
  'checkout_orders_total{route="/cart"} 8',
  "# TYPE checkout_temp_celsius gauge",
  'checkout_temp_celsius{room="a"} 23.5',
  "",
].join("\n");

interface SeriesPage {
  metric: string;
  unit: string;
  points: Array<{ count: number; mean: number }>;
}

function series(appId: string, metric: string): Promise<SeriesPage> {
  return waitFor(
    async () =>
      (await (
        await fetch(
          `${testServer.baseUrl}/api/apps/${appId}/metrics/series?metric=${metric}&stepSeconds=60`,
          { headers: ADMIN_HEADERS },
        )
      ).json()) as SeriesPage,
    (page) => page.points?.length > 0,
    20000,
  );
}

const push = (path: string, body: string, key = testServer.publicKey) =>
  fetch(
    `${testServer.baseUrl}/api/1/${path}?sentry_key=${encodeURIComponent(key)}`,
    { method: "POST", body },
  );

describe("Prometheus text push", () => {
  beforeAll(async () => {
    testServer = await startTestServer("service");
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("stores every label set of a pushed metric in the series", async () => {
    expect((await push("metrics", EXPOSITION)).status).toBe(200);
    const orders = await series(testServer.appId, "checkout_orders_total");
    expect(orders.points[0]).toMatchObject({ count: 2, mean: 25 });
    expect(orders.unit).toBe("none");
    expect(
      (await series(testServer.appId, "checkout_temp_celsius")).points[0]?.mean,
    ).toBe(23.5);
  }, 40000);

  it("refuses a body without samples and a key that is unknown", async () => {
    expect((await push("metrics", "# nothing here\n")).status).toBe(400);
    expect((await push("metrics", EXPOSITION, "0".repeat(32))).status).toBe(401);
  }, 30000);

  it("stores OTLP gauges and a histogram's sum and count in the series", async () => {
    const body = JSON.stringify({
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: "queue.depth",
                  gauge: {
                    dataPoints: [
                      { attributes: [{ key: "queue", value: { stringValue: "emails" } }], asInt: "4" },
                    ],
                  },
                },
                {
                  name: "http.latency",
                  histogram: {
                    aggregationTemporality: 2,
                    dataPoints: [{ count: "5", sum: 12.5 }],
                  },
                },
              ],
            },
          ],
        },
      ],
    });
    expect((await push("otlp/v1/metrics", body)).status).toBe(200);
    expect((await series(testServer.appId, "queue.depth")).points[0]?.mean).toBe(4);
    expect((await series(testServer.appId, "http.latency_sum")).points[0]?.mean).toBe(12.5);
    expect((await series(testServer.appId, "http.latency_count")).points[0]?.mean).toBe(5);
  }, 40000);
});
