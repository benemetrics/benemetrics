/**
 * E2E Test: where an alert starts firing.
 *
 * A rule on `error_count > 2` stays quiet at two errors and fires at three,
 * with the breaching value in the webhook; a rule on `fatal_count` does not
 * fire on errors that are not fatal.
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
const ERRORS_RULE = `errors-${Date.now()}`;
const FATALS_RULE = `fatals-${Date.now()}`;

let testServer: TestServer;
let webhook: ReturnType<typeof Bun.serve>;
const deliveries: Array<Record<string, unknown>> = [];

async function ingestError(): Promise<void> {
  const eventId = crypto.randomUUID();
  const response = await fetch(
    `${testServer.baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event_id: eventId,
        level: "error",
        message: "threshold boom",
        environment: "test",
      }),
    },
  );
  expect(response.status).toBe(200);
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

async function queuedNotifications(): Promise<number> {
  const nats = await connectNats();
  try {
    const queue = await (
      await jetstreamManager(nats)
    ).streams.get(STREAMS.QUEUE);
    return (await queue.info()).state.last_seq;
  } finally {
    await nats.close();
  }
}

const delivered = (name: string) =>
  deliveries.filter((entry) => entry.ruleName === name);

describe("Alert threshold", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    webhook = Bun.serve({
      port: 0,
      fetch: async (request) => {
        deliveries.push(
          (await request.json().catch(() => ({}))) as Record<string, unknown>,
        );
        return new Response("{}", {
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    const connection = (await (
      await api("POST", "/api/settings/alert-connections", {
        name: `threshold-webhook-${Date.now()}`,
        type: "webhook",
        secrets: { url: `http://localhost:${webhook.port}/hook` },
      })
    ).json()) as { id: string };
    const channel = await api(
      "POST",
      `/api/projects/${testServer.projectId}/channels`,
      {
        name: `threshold-webhook-${Date.now()}`,
        connectionId: connection.id,
      },
    );
    expect(channel.status).toBe(200);
    const { id } = (await channel.json()) as { id: string };
    for (const [name, metric, threshold] of [
      [ERRORS_RULE, "error_count", 2],
      [FATALS_RULE, "fatal_count", 0],
    ] as const) {
      const rule = await api("POST", `/api/apps/${testServer.appId}/rules`, {
        name,
        trigger: "threshold",
        metric,
        operator: "gt",
        threshold,
        windowSeconds: 3600,
        channelIds: [id],
      });
      expect(rule.status).toBe(200);
    }
  }, 40000);

  afterAll(() => {
    webhook?.stop(true);
    testServer?.stop();
  });

  it("stays quiet at the threshold and fires one error past it", async () => {
    await ingestError();
    await ingestError();

    const before = await queuedNotifications();
    await evaluateThresholdRules(testServer.appId, testServer.projectId);
    expect(await queuedNotifications()).toBe(before);
    expect(deliveries).toHaveLength(0);

    await ingestError();
    await evaluateThresholdRules(testServer.appId, testServer.projectId);
    await waitFor(
      async () => delivered(ERRORS_RULE),
      (rows) => rows.length > 0,
      25000,
    );
    expect(delivered(ERRORS_RULE)).toHaveLength(1);
    expect(delivered(ERRORS_RULE)[0]).toMatchObject({
      metric: "error_count",
      value: 3,
      threshold: 2,
      appId: testServer.appId,
    });
  }, 90000);

  it("does not fire a fatal-count rule on errors that are not fatal", async () => {
    expect(delivered(FATALS_RULE)).toHaveLength(0);
  }, 30000);
});
