/**
 * Integration: threshold alerting across services. Ingested events become
 * ClickHouse metric samples, the evaluator reads them, publishes the firing
 * on NATS, and the notification consumer delivers it to a local webhook.
 * The routes, the evaluator's decisions and the DAOs are unit and DAO tests.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { evaluateThresholdRules } from "../alerting/evaluation";
import {
  handleFetch as fetch,
  TEST_ORIGIN,
  waitForStoredEvent,
  startTestApp,
  makeApiRequest,
  uniq,
  json,
  type TestApp,
  waitFor,
  makeWebhookWaiter,
  metricSamplesForEvent,
} from "./test-helpers";

const apiRequest = makeApiRequest(() => TEST_ORIGIN);

let webhookServer: ReturnType<typeof Bun.serve>;
let webhookUrl = "";
const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
const waitForWebhook = makeWebhookWaiter(() => webhookCalls);

beforeAll(() => {
  webhookServer = Bun.serve({
    port: 0,
    fetch: async (request) => {
      webhookCalls.push({
        url: request.url,
        body: await request.json().catch(() => ({})),
      });
      return Response.json({ ok: true });
    },
  });
  webhookUrl = `http://localhost:${webhookServer.port}/hook`;
});

afterAll(() => {
  webhookServer.stop();
});

// Ingestion is asynchronous (NATS -> ClickHouse): once the stored event and
// its metric samples are visible, the app's rules are evaluated once, as
// the sweeper would.
async function ingest(app: TestApp, event: Record<string, unknown>) {
  const eventId = crypto.randomUUID();
  const response = await fetch(
    `${TEST_ORIGIN}/api/1/store/?sentry_key=${encodeURIComponent(app.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_id: eventId, ...event }),
    },
  );
  expect(response.status).toBe(200);
  await waitForStoredEvent(eventId);
  await waitFor(
    () => metricSamplesForEvent(eventId),
    (samples) => samples.length > 0,
  );
}

async function ruleTo(app: TestApp, rule: Record<string, unknown>) {
  const connection = await json<{ id: string }>(
    await apiRequest("POST", "/api/settings/alert-connections", {
      name: `hook-${uniq()}`,
      type: "webhook",
      secrets: { url: webhookUrl },
    }),
  );
  const channel = await json<{ id: string }>(
    await apiRequest("POST", `/api/projects/${app.projectId}/channels`, {
      name: `hook-${uniq()}`,
      connectionId: connection.id,
    }),
  );
  const name = `rule ${uniq()}`;
  const created = await apiRequest("POST", `/api/apps/${app.id}/rules`, {
    name,
    operator: "gt",
    windowSeconds: 3600,
    channelIds: [channel.id],
    ...rule,
  });
  expect(created.status).toBe(200);
  return name;
}

async function delivered(name: string) {
  const bodies = await waitForWebhook((body) => body.ruleName === name);
  return bodies.find((body) => body.ruleName === name)!;
}

describe("threshold alerting", () => {
  it("delivers an error_count breach to the rule's webhook", async () => {
    const app = await startTestApp();
    const name = await ruleTo(app, { metric: "error_count", threshold: 2 });

    for (let i = 0; i < 3; i += 1)
      await ingest(app, { level: "error", message: `boom ${i}` });
    await evaluateThresholdRules(app.id, app.projectId);

    expect(await delivered(name)).toMatchObject({
      metric: "error_count",
      value: 3,
      threshold: 2,
      severity: "warning",
      appId: app.id,
    });
  });

  it("counts fatal events apart from errors", async () => {
    const app = await startTestApp();
    const name = await ruleTo(app, { metric: "fatal_count", threshold: 0 });

    await ingest(app, { level: "error", message: "just an error" });
    await ingest(app, { level: "fatal", message: "fatal!" });
    await evaluateThresholdRules(app.id, app.projectId);

    expect(await delivered(name)).toMatchObject({
      metric: "fatal_count",
      value: 1,
    });
  });

  it("takes a latency percentile from transaction measurements", async () => {
    const app = await startTestApp();
    const name = await ruleTo(app, {
      metric: "latency",
      threshold: 400,
      measurement: "duration",
      percentile: 95,
    });

    for (const duration of [100, 200, 300, 400, 500])
      await ingest(app, {
        transaction: "GET /api/test",
        measurements: { duration: { value: duration } },
      });
    await evaluateThresholdRules(app.id, app.projectId);

    // ClickHouse's interpolated p95 of 100..500 is 480.
    const notification = await delivered(name);
    expect(notification.metric).toBe("latency");
    expect(notification.value).toBeCloseTo(480);
  });

  it("lists the app's measurement names a page at a time, by prefix", async () => {
    const app = await startTestApp();
    await ingest(app, {
      transaction: "GET /measure",
      measurements: { duration: { value: 10 }, custom_metric: { value: 5 } },
    });
    const names = async (query = "") =>
      json<string[]>(
        await apiRequest("GET", `/api/apps/${app.id}/measurements${query}`),
      );

    expect(await names()).toEqual(["custom_metric", "duration"]);
    const [first] = await names("?limit=1");
    expect(await names(`?limit=1&cursor=${first}`)).toEqual(["duration"]);
    expect(await names("?q=cust")).toEqual(["custom_metric"]);
  });
});
