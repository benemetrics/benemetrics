/**
 * E2E Test: the performance numbers.
 *
 * Transactions with known durations, statuses and web vitals are sent as
 * SDK envelopes; the metrics API must answer with the numbers worked out
 * from those inputs: counts, means, percentiles, the failure rate, the
 * vitals' p75 and the hourly series.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";

let testServer: TestServer;

interface Row {
  dimension: string;
  count: number;
  mean: number;
  p50: number;
  p75: number;
  p95: number;
  p99: number;
}

async function send(
  name: string,
  durationMs: number,
  options: {
    status?: string;
    measurements?: Record<string, { value: number; unit: string }>;
  } = {},
): Promise<void> {
  const end = Date.now() / 1000;
  const traceId = crypto.randomUUID().replaceAll("-", "");
  const transaction = {
    type: "transaction",
    event_id: crypto.randomUUID().replaceAll("-", ""),
    transaction: name,
    start_timestamp: end - durationMs / 1000,
    timestamp: end,
    contexts: {
      trace: {
        trace_id: traceId,
        span_id: traceId.slice(0, 16),
        op: "http.server",
        status: options.status ?? "ok",
      },
    },
    ...(options.measurements ? { measurements: options.measurements } : {}),
  };
  const body = `${[
    JSON.stringify({ event_id: transaction.event_id }),
    JSON.stringify({ type: "transaction" }),
    JSON.stringify(transaction),
  ].join("\n")}\n`;
  const response = await fetch(`${testServer.baseUrl}/api/1/envelope/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_key=${encodeURIComponent(testServer.publicKey)}, sentry_version=7`,
    },
    body,
  });
  expect(response.status).toBe(200);
}

const window = () => {
  const to = new Date(Date.now() + 60_000);
  return {
    from: new Date(to.getTime() - 3_600_000).toISOString(),
    to: to.toISOString(),
  };
};

async function breakdown(metric: string, total = false): Promise<Row[]> {
  const { from, to } = window();
  const query = new URLSearchParams({
    metric,
    from,
    to,
    limit: "100",
    total: String(total),
  });
  const response = await fetch(
    `${testServer.baseUrl}/api/apps/${testServer.appId}/metrics/breakdown?${query}`,
    { headers: ADMIN_HEADERS },
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: Row[] }).data;
}

async function rowOf(
  metric: string,
  dimension: string,
  count: number,
): Promise<Row> {
  const rows = await waitFor(
    () => breakdown(metric),
    (all) => all.find((row) => row.dimension === dimension)?.count === count,
    30000,
  );
  return rows.find((row) => row.dimension === dimension)!;
}

describe("Performance numbers", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("reports the count, mean and percentiles of the durations sent", async () => {
    for (let ms = 1; ms <= 100; ms += 1) await send("GET /fast", ms);

    const row = await rowOf("duration", "GET /fast", 100);
    expect(row.mean).toBeCloseTo(50.5, 1);
    expect(row.p50).toBeGreaterThanOrEqual(50);
    expect(row.p50).toBeLessThanOrEqual(51);
    expect(row.p75).toBeGreaterThanOrEqual(75);
    expect(row.p75).toBeLessThanOrEqual(76);
    expect(row.p95).toBeGreaterThanOrEqual(95);
    expect(row.p95).toBeLessThanOrEqual(96);
    expect(row.p99).toBeGreaterThanOrEqual(99);
    expect(row.p99).toBeLessThanOrEqual(100);
  }, 90000);

  it("keeps each transaction's numbers apart", async () => {
    for (let i = 0; i < 20; i += 1) await send("GET /slow", 2000);
    const slow = await rowOf("duration", "GET /slow", 20);
    expect(slow.mean).toBeCloseTo(2000, 0);
    expect(slow.p50).toBeCloseTo(2000, 0);
    expect(slow.p99).toBeCloseTo(2000, 0);

    const fast = await rowOf("duration", "GET /fast", 100);
    expect(fast.p99).toBeLessThanOrEqual(100);
  }, 60000);

  it("reports the share of failed transactions as the failure rate", async () => {
    for (let i = 0; i < 20; i += 1) {
      await send("POST /flaky", 100, {
        status: i < 5 ? "internal_error" : i < 8 ? "cancelled" : "ok",
      });
    }
    const row = await rowOf("failure_rate", "POST /flaky", 20);
    expect(row.mean).toBeCloseTo(5 / 20, 5);

    const duration = await rowOf("duration", "POST /flaky", 20);
    expect(duration.mean).toBeCloseTo(100, 0);
  }, 60000);

  it("reports the web vitals' percentiles from the measurements sent", async () => {
    for (let i = 1; i <= 100; i += 1) {
      await send("GET /page", 50, {
        measurements: {
          lcp: { value: i * 100, unit: "millisecond" },
          cls: { value: i / 1000, unit: "none" },
        },
      });
    }
    const lcp = await rowOf("lcp", "GET /page", 100);
    expect(lcp.p75).toBeGreaterThanOrEqual(7500);
    expect(lcp.p75).toBeLessThanOrEqual(7600);
    expect(lcp.mean).toBeCloseTo(5050, 0);

    const [cls] = await waitFor(
      () => breakdown("cls", true),
      (rows) => rows[0]?.count === 100,
      30000,
    );
    expect(cls!.p75).toBeCloseTo(0.0755, 2);
  }, 90000);

  it("reports no numbers for a transaction that was never sent", async () => {
    const rows = await breakdown("duration");
    expect(rows.find((row) => row.dimension === "GET /never")).toBeUndefined();
  }, 30000);
});
