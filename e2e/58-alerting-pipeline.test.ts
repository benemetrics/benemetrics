/**
 * E2E Test: the full alerting pipeline.
 *
 * ingest → threshold evaluation → notification → webhook.
 * The rule is evaluated deterministically after the ClickHouse samples are
 * visible (the sweeper's trigger point), then the test waits for the real
 * notification consumer to POST to a local webhook receiver.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  waitFor,
  type TestServer,
  makeApiRequest,
  connectNats,
} from "./test-helpers";
import { jetstreamManager } from "@nats-io/jetstream";
import { evaluateThresholdRules } from "../backend/alerting/evaluation";
import { STREAMS } from "../backend/nats";
import { chQuery } from "../clickhouse/client";
import { raw } from "../clickhouse/params";
import { metrics } from "../clickhouse/schema/metrics";
const api = makeApiRequest(() => testServer.baseUrl);

const RULE_NAME = `pipeline-${Date.now()}`;
const MESSAGE = `pipeline boom ${Date.now()}`;

let testServer: TestServer;
let webhook: ReturnType<typeof Bun.serve>;
let webhookUrl = "";
const deliveries: Array<Record<string, unknown>> = [];

async function ingest(eventId: string): Promise<void> {
  const response = await fetch(
    `${testServer.baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event_id: eventId,
        level: "error",
        message: MESSAGE,
        environment: "test",
      }),
    },
  );
  expect(response.status).toBe(200);
}

async function waitForStored(eventId: string): Promise<void> {
  await waitFor(
    async () =>
      (await api("GET", `/api/apps/${testServer!.appId}/events/${eventId}`))
        .status,
    (status) => status === 200,
    20000,
  );
  await waitFor(
    () =>
      chQuery(
        raw(
          `SELECT 1 FROM ${metrics.qualifiedName} WHERE eventId = {eventId:String} LIMIT 1`,
          { eventId },
        ),
      ),
    (rows) => rows.length > 0,
    20000,
  );
}

describe("Alerting pipeline", () => {
  beforeAll(async () => {
    testServer = await startTestServer();

    webhook = Bun.serve({
      port: 0,
      fetch: async (request) => {
        deliveries.push(
          (await request.json().catch(() => ({}))) as Record<string, unknown>,
        );
        return new Response(JSON.stringify({ ok: true }), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    webhookUrl = `http://localhost:${webhook.port}/hook`;

    const connection = (await (
      await api("POST", "/api/settings/alert-connections", {
        name: `pipeline-webhook-${Date.now()}`,
        type: "webhook",
        secrets: { url: webhookUrl },
      })
    ).json()) as { id: string };
    const channel = await api(
      "POST",
      `/api/projects/${testServer.projectId}/channels`,
      {
        name: `pipeline-webhook-${Date.now()}`,
        connectionId: connection.id,
      },
    );
    expect(channel.status).toBe(200);
    const channelData = (await channel.json()) as { id: string };

    const rule = await api("POST", `/api/apps/${testServer.appId}/rules`, {
      name: RULE_NAME,
      trigger: "threshold",
      metric: "error_count",
      operator: "gt",
      threshold: 2,
      windowSeconds: 3600,
      channelIds: [channelData.id],
    });
    expect(rule.status).toBe(200);
  }, 40000);

  afterAll(() => {
    webhook?.stop(true);
    testServer?.stop();
  });

  it("fires, delivers the webhook and stays quiet during the cooldown", async () => {
    const eventIds = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];
    for (const eventId of eventIds) await ingest(eventId);
    for (const eventId of eventIds) await waitForStored(eventId);

    // The sweeper reads the ClickHouse window; evaluate once it is visible.
    await evaluateThresholdRules(testServer.appId, testServer.projectId);

    const fired = () =>
      deliveries.filter((entry) => entry.ruleName === RULE_NAME);
    await waitFor(
      async () => fired(),
      (rows) => rows.length > 0,
      25000,
    );
    expect(fired()[0]).toMatchObject({
      metric: "error_count",
      value: 3,
      threshold: 2,
      appId: testServer.appId,
    });

    // A second sweep over the same window is inside the cooldown: it
    // queues no further notification.
    const nats = await connectNats();
    try {
      const queue = await (
        await jetstreamManager(nats)
      ).streams.get(STREAMS.QUEUE);
      const before = (await queue.info()).state.last_seq;
      await evaluateThresholdRules(testServer.appId, testServer.projectId);
      expect((await queue.info()).state.last_seq).toBe(before);
    } finally {
      await nats.close();
    }
    expect(fired()).toHaveLength(1);
  }, 60000);
});
