/**
 * E2E Test: the LLM pages of an `ai` app in the real UI.
 *
 * Thirty calls, one per two hours over the last three days, are ingested over
 * OTLP. The Performance page reads them from the 7-day window (the hourly
 * rollup) and the review page queues them.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { llmCallsDAO } from "clickhouse";
import {
  ADMIN_HEADERS,
  ADMIN_JWT,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
import { bodyText, setControlValue, waitForTextInUI } from "./ui-helpers";

const MODEL = "e2e-ui-model";

let server: TestServer;
let view: Bun.WebView;
let appUrl = "";

const admin = (path: string, method = "GET", body?: unknown) =>
  fetch(`${server.baseUrl}${path}`, {
    method,
    headers: ADMIN_HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeAll(async () => {
  server = await startTestServer();
  const created = await admin(`/api/projects/${server.projectId}/apps`, "POST", {
    name: "UI AI",
    platform: "ai",
  });
  expect(created.status).toBe(200);
  const { id, publicKey } = (await created.json()) as { id: string; publicKey: string };
  expect(
    (await admin(`/api/apps/${id}/ai-config`, "PUT", { contentMode: "full", redactions: [] })).status,
  ).toBe(200);

  const now = Date.now();
  const spans = Array.from({ length: 30 }, (_, index) => {
    const start = now - (index + 1) * 2 * 3_600_000;
    return {
      traceId: crypto.randomUUID().replaceAll("-", ""),
      spanId: crypto.randomUUID().replaceAll("-", "").slice(0, 16),
      name: `chat ${MODEL}`,
      kind: 3,
      startTimeUnixNano: String(BigInt(start) * 1_000_000n),
      endTimeUnixNano: String(BigInt(start + 200) * 1_000_000n),
      status: { code: 1 },
      attributes: [
        { key: "gen_ai.operation.name", value: { stringValue: "chat" } },
        { key: "gen_ai.provider.name", value: { stringValue: "openai" } },
        { key: "gen_ai.request.model", value: { stringValue: MODEL } },
        { key: "gen_ai.usage.input_tokens", value: { intValue: "10" } },
        { key: "gen_ai.usage.output_tokens", value: { intValue: "5" } },
      ],
    };
  });
  const ingested = await fetch(
    `${server.baseUrl}/api/1/otlp/v1/traces?sentry_key=${publicKey}`,
    {
      method: "POST",
      body: JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: [{ key: "service.version", value: { stringValue: "9.9.9" } }] },
            scopeSpans: [{ spans }],
          },
        ],
      }),
    },
  );
  expect(ingested.status).toBe(200);
  appUrl = `${server.baseUrl}/projects/${server.projectId}/apps/${id}`;
  await waitFor(
    async () =>
      (
        (await (
          await admin(
            `/api/apps/${id}/llm/usage?from=${new Date(now - 3_600_000 * 80).toISOString()}&groupBy=user`,
          )
        ).json()) as { data: { calls: number }[] }
      ).data.reduce((sum, row) => sum + row.calls, 0),
    (calls) => calls === 30,
    30000,
  );
  await llmCallsDAO.reconcileHourly(new Date(now - 3_600_000 * 80).toISOString());

  view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
  await primeSession(view, server.baseUrl, ADMIN_JWT);
}, 60000);

afterAll(async () => {
  await view?.close();
  server?.stop();
});

describe("LLM pages UI", () => {
  it("shows the calls, tokens and usage of the 7-day window", async () => {
    await view.navigate(`${appUrl}/performance`);
    await waitForTextInUI(view, "Most expensive calls");
    expect(await setControlValue(view, 'select[aria-label="Time window"]', "7d")).toBe(true);

    const body = await waitFor(
      () => bodyText(view),
      (text) => /calls\s+30/i.test(text),
      20000,
    );
    expect(body).toMatch(/cost per hour/i);
    expect(body).toMatch(/tokens\s+450/i);
    expect(body).toContain("300 in · 150 out");
    expect(body).toContain(MODEL);
    expect(body).toContain("No priced calls in this window.");
  }, 60000);

  it("lists the calls on the Events tab, narrowed by the address", async () => {
    await view.navigate(`${appUrl}/events?window=7d`);
    const body = await waitForTextInUI(view, MODEL);
    expect(body).toMatch(/chat e2e-ui-model/);
    await view.navigate(`${appUrl}/events?window=7d&status=error`);
    await waitForTextInUI(view, "No calls.");
    expect((await bodyText(view)).split("No calls.")[0]).not.toContain(`chat ${MODEL}`);
  }, 30000);

  it("compares the releases of the calls", async () => {
    await view.navigate(`${appUrl}/releases`);
    const body = await waitForTextInUI(view, "9.9.9");
    expect(body).toMatch(/9\.9\.9\s+[^\n\t]*ago\s+30/);
    expect(body).not.toMatch(/crash-free/i);
  }, 30000);

  it("queues the calls for review", async () => {
    await view.navigate(`${appUrl}/llm-review`);
    const body = await waitForTextInUI(view, MODEL);
    expect(body).not.toContain("Every call from the last 30 days has a review.");
  }, 30000);
});
