/**
 * E2E Test: the numbers on the performance page.
 *
 * Transactions with known durations, failures and web vitals are sent as
 * SDK envelopes; the page, in a real browser, must show the figures worked
 * out from them: throughput, p50, p95 and failure rate per transaction,
 * and the LCP, INP and CLS cards.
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
import { bodyText, waitForTextInUI } from "./ui-helpers";

let testServer: TestServer;
let view: Bun.WebView;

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
  const response = await fetch(`${testServer.baseUrl}/api/1/envelope/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_key=${encodeURIComponent(testServer.publicKey)}, sentry_version=7`,
    },
    body: `${[
      JSON.stringify({ event_id: transaction.event_id }),
      JSON.stringify({ type: "transaction" }),
      JSON.stringify(transaction),
    ].join("\n")}\n`,
  });
  expect(response.status).toBe(200);
}

async function sendMany(
  count: number,
  one: (index: number) => Promise<void>,
): Promise<void> {
  for (let start = 0; start < count; start += 24) {
    await Promise.all(
      Array.from({ length: Math.min(24, count - start) }, (_, i) =>
        one(start + i),
      ),
    );
  }
}

async function samples(metric: string, dimension: string): Promise<number> {
  const to = new Date(Date.now() + 60_000);
  const query = new URLSearchParams({
    metric,
    from: new Date(to.getTime() - 86_400_000).toISOString(),
    to: to.toISOString(),
    limit: "100",
    total: "false",
  });
  const response = await fetch(
    `${testServer.baseUrl}/api/apps/${testServer.appId}/metrics/breakdown?${query}`,
    { headers: ADMIN_HEADERS },
  );
  const body = (await response.json()) as {
    data: Array<{ dimension: string; count: number }>;
  };
  return body.data.find((row) => row.dimension === dimension)?.count ?? 0;
}

describe("Performance page numbers", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);

    await sendMany(144, (i) =>
      send("GET /ui-a", 200, { status: i < 36 ? "internal_error" : "ok" }),
    );
    await sendMany(72, () =>
      send("GET /ui-b", 2000, {
        measurements: {
          lcp: { value: 3000, unit: "millisecond" },
          inp: { value: 150, unit: "millisecond" },
          cls: { value: 0.05, unit: "none" },
        },
      }),
    );
    for (const [metric, name, count] of [
      ["duration", "GET /ui-a", 144],
      ["duration", "GET /ui-b", 72],
      ["failure_rate", "GET /ui-a", 144],
      ["lcp", "GET /ui-b", 72],
      ["inp", "GET /ui-b", 72],
      ["cls", "GET /ui-b", 72],
    ] as const) {
      await waitFor(
        () => samples(metric, name),
        (seen) => seen === count,
        40000,
      );
    }
    await view.navigate(
      `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}/performance`,
    );
    await waitForTextInUI(view, "GET /ui-a", 30000);
  }, 180000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("shows each transaction's throughput, percentiles and failure rate", async () => {
    const text = (await bodyText(view)).replace(/\s+/g, " ");
    expect(text).toMatch(/GET \/ui-a 0\.1 200ms 200ms 25%/);
    expect(text).toMatch(/GET \/ui-b 0\.05 2000ms 2000ms 0%/);
  }, 30000);

  it("shows the web vitals' p75", async () => {
    const text = (await bodyText(view)).replace(/\s+/g, " ");
    expect(text).toContain("LCP 3.00 s");
    expect(text).toContain("INP 150 ms");
    expect(text).toContain("CLS 0.05");
  }, 30000);
});
