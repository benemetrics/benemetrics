/**
 * API Test: Alerting rules (project channels + app rules + threshold evaluation)
 *
 * Exercises the alerting endpoints under /api/projects/:id/channels and
 * /api/apps/:appId/rules:
 *   - Channel CRUD (webhook/slack/rocketchat/email) — project-scoped
 *   - Rule CRUD (metric, operator, threshold, window, channels)
 *   - Threshold evaluation triggered by ingestion (error_count, fatal_count,
 *     new_issue_count, latency) with a fixed cooldown
 *   - Uniform delivery: webhook/slack/rocketchat all POST to the configured URL,
 *     which the test observes through a local fake receiver
 * Runs in-process through app.handle (no listener, no port).
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { evaluateThresholdRules } from "../alerting/evaluation";
import { issueDAO } from "db/dao/issues";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { alertChannelDAO } from "db/dao/alerts/channels";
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
  connectTestNats,
} from "./test-helpers";
import { jetstreamManager, type JetStreamManager } from "@nats-io/jetstream";
import type { NatsConnection } from "@nats-io/transport-node";
import { STREAMS } from "../nats";
const apiRequest = makeApiRequest(() => TEST_ORIGIN);
const baseUrl = TEST_ORIGIN;

// Fake receiver for every outbound channel (webhook/slack/rocketchat all POST here).
let webhookServer: any;
let webhookUrl = "";
const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
const waitForWebhook = makeWebhookWaiter(() => webhookCalls);
let nats: NatsConnection;
let jsm: JetStreamManager;

// Legacy store ingestion: the path segment is the app ingest key and the
// DSN public key is sent as the sentry_key query param.
//
// Ingestion is asynchronous (NATS -> ClickHouse): after the stored event
// *and its metric samples* are visible, the app's threshold rules are
// evaluated once explicitly — the per-app work queue keeps that
// evaluation ordered after any ingestion-triggered issue tracking
// (cooldowns keep it one-shot). The sweeper reads the samples, so waiting
// for them is what makes the evaluation deterministic.
async function ingestEvent(
  app: TestApp,
  event: Record<string, unknown>,
): Promise<Response> {
  const response = await fetch(
    `${baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(app.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    },
  );
  const eventId = event.event_id;
  if (response.ok && typeof eventId === "string") {
    await waitForStoredEvent(eventId);
    await waitFor(
      () => metricSamplesForEvent(eventId),
      (samples) => samples.length > 0,
    );
    await evaluateThresholdRules(app.id, app.projectId);
  }
  return response;
}

function errorEvent(
  id: string,
  message: string,
  level = "error",
): Record<string, unknown> {
  return { event_id: id, level, message, environment: "test" };
}

function transactionEvent(
  id: string,
  duration: number,
): Record<string, unknown> {
  return {
    event_id: id,
    transaction: "GET /api/test",
    measurements: { duration: { value: duration } },
  };
}

describe("Alerting (channels, rules, threshold evaluation)", () => {
  beforeAll(async () => {
    nats = await connectTestNats();
    jsm = await jetstreamManager(nats);
    webhookServer = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const body = await request.json().catch(() => ({}));
        webhookCalls.push({ url: request.url, body });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    webhookUrl = `http://localhost:${webhookServer.port}/hook`;
  });

  afterAll(async () => {
    webhookServer.stop();
    await nats.close();
  });

  describe("Channel create/list (project scope)", () => {
    it("creates and lists a webhook channel", async () => {
      const appRecord = await startTestApp();
      const created = await json<{
        id: string;
        name: string;
        type: string;
        config: Record<string, unknown>;
        projectId: string | null;
      }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `ops-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );

      expect(created.id).toBeDefined();
      expect(created.type).toBe("webhook");
      expect(created.config.url).toBe(webhookUrl);
      expect(created.projectId).toBe(appRecord.projectId);

      const list = await json<Array<{ id: string }>>(
        await apiRequest(
          "GET",
          `/api/projects/${appRecord.projectId}/channels`,
        ),
      );
      expect(list.some((channel) => channel.id === created.id)).toBe(true);
    });

    it("redacts secrets in channel responses", async () => {
      const appRecord = await startTestApp();
      const created = await json<{
        projectId: string;
        id: string;
        config: Record<string, unknown>;
        secretsConfigured: string[];
      }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `redact-${uniq()}`,
            type: "slack",
            config: { token: "xoxb-secret", channel: "#alerts" },
          },
        ),
      );
      // The secret value never leaves the server; its key is reported.
      expect(created.config).toEqual({ channel: "#alerts" });
      expect(created.secretsConfigured).toEqual(["token"]);

      const fetched = await json<{
        config: Record<string, unknown>;
        secretsConfigured: string[];
      }>(
        await apiRequest(
          "GET",
          `/api/projects/${created.projectId}/channels/${created.id}`,
        ),
      );
      expect(fetched.config).toEqual({ channel: "#alerts" });
      expect(fetched.secretsConfigured).toEqual(["token"]);

      const listed = await json<
        Array<{
          id: string;
          config: Record<string, unknown>;
          secretsConfigured: string[];
        }>
      >(
        await apiRequest(
          "GET",
          `/api/projects/${appRecord.projectId}/channels`,
        ),
      );
      const entry = listed.find((channel) => channel.id === created.id);
      expect(entry?.config).toEqual({ channel: "#alerts" });
      expect(entry?.secretsConfigured).toEqual(["token"]);
    });

    it("allows concurrent creates of the same project channel name", async () => {
      const appRecord = await startTestApp();
      const name = `race-${uniq()}`;

      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          apiRequest("POST", `/api/projects/${appRecord.projectId}/channels`, {
            name,
            type: "webhook",
            config: { url: webhookUrl },
          }),
        ),
      );

      const statuses = responses.map((response) => response.status);
      expect(statuses.filter((status) => status === 200)).toHaveLength(5);

      const list = await json<Array<{ id: string; name: string }>>(
        await apiRequest(
          "GET",
          `/api/projects/${appRecord.projectId}/channels`,
        ),
      );
      const created = list.filter((channel) => channel.name === name);
      expect(created).toHaveLength(5);
    });

    it("updates and deletes a channel, refusing sole-target deletion", async () => {
      const appRecord = await startTestApp();
      const created = await json<{
        projectId: string;
        id: string;
        name: string;
        type: string;
        config: Record<string, unknown>;
      }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `ops-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );

      const fetched = await json<{ id: string; name: string }>(
        await apiRequest(
          "GET",
          `/api/projects/${created.projectId}/channels/${created.id}`,
        ),
      );
      expect(fetched.id).toBe(created.id);

      const renamed = `${created.name}-renamed`;
      const patched = await json<{
        name: string;
        config: Record<string, unknown>;
      }>(
        await apiRequest(
          "PATCH",
          `/api/projects/${created.projectId}/channels/${created.id}`,
          {
            name: renamed,
            config: { url: `${webhookUrl}?v=2` },
          },
        ),
      );
      expect(patched.name).toBe(renamed);
      expect(patched.config.url).toBe(`${webhookUrl}?v=2`);

      const rule = await json<{ id: string; appId: string }>(
        await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
          name: `sole-${uniq()}`,
          metric: "error_count",
          operator: "gt",
          threshold: 1,
          windowSeconds: 60,
          channelIds: [created.id],
        }),
      );

      const blocked = await apiRequest(
        "DELETE",
        `/api/projects/${created.projectId}/channels/${created.id}`,
      );
      expect(blocked.status).toBe(409);

      const replacement = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `replacement-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );
      await apiRequest("PATCH", `/api/apps/${rule.appId}/rules/${rule.id}`, {
        channelIds: [replacement.id],
      });

      expect(
        (
          await apiRequest(
            "DELETE",
            `/api/projects/${created.projectId}/channels/${created.id}`,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await apiRequest(
            "GET",
            `/api/projects/${created.projectId}/channels/${created.id}`,
          )
        ).status,
      ).toBe(404);
    });

    it("rejects a blank channel name with 400", async () => {
      const { id } = (await (
        await apiRequest("POST", "/api/projects", { name: "Ch" })
      ).json()) as { id: string };
      expect(
        (
          await apiRequest("POST", `/api/projects/${id}/channels`, {
            name: " ",
            type: "webhook",
          })
        ).status,
      ).toBe(400);
    });

    it("merges channel PATCHes in place and replaces the config on a type change", async () => {
      const project = (await (
        await apiRequest("POST", "/api/projects", { name: "Channel merge" })
      ).json()) as { id: string };
      const base = `/api/projects/${project.id}/channels`;
      const channel = (await (
        await apiRequest("POST", base, {
          name: "hook",
          type: "webhook",
          config: { url: "http://127.0.0.1:1/hook" },
        })
      ).json()) as { id: string };
      const [renamed, secret] = await Promise.all([
        apiRequest("PATCH", `${base}/${channel.id}`, { name: "renamed" }),
        apiRequest("PATCH", `${base}/${channel.id}`, {
          config: { secret: "s" },
        }),
      ]);
      expect([renamed.status, secret.status]).toEqual([200, 200]);
      const merged = (await (
        await apiRequest("GET", `${base}/${channel.id}`)
      ).json()) as Record<string, unknown>;
      expect(merged.name).toBe("renamed");
      expect(merged.config).toEqual({ url: "http://127.0.0.1:1/hook" });
      expect(merged.secretsConfigured).toEqual(["secret"]);

      const retyped = (await (
        await apiRequest("PATCH", `${base}/${channel.id}`, {
          type: "slack",
          config: { channel: "#ops" },
        })
      ).json()) as Record<string, unknown>;
      expect(retyped.config).toEqual({ channel: "#ops" });
      expect(retyped.secretsConfigured).toEqual([]);

      const other = (await (
        await apiRequest("POST", "/api/projects", { name: "Other" })
      ).json()) as { id: string };
      const foreign = await apiRequest(
        "PATCH",
        `/api/projects/${other.id}/channels/${channel.id}`,
        { name: "stolen" },
      );
      expect(foreign.status).toBe(404);
    });
    it("rejects an unknown channel type (400)", async () => {
      const appRecord = await startTestApp();
      const response = await apiRequest(
        "POST",
        `/api/projects/${appRecord.projectId}/channels`,
        {
          name: `bad-${uniq()}`,
          type: "carrier-pigeon",
          config: {},
        },
      );
      expect(response.status).toBe(400);
    });
  });

  describe("Rule CRUD", () => {
    it("creates, lists, patches and deletes a rule", async () => {
      const appRecord = await startTestApp();
      const created = await json<{
        appId: string;
        id: string;
        name: string;
        metric: string;
        operator: string;
        threshold: number;
        windowSeconds: number;
        channelIds: string[];
        isEnabled: boolean;
      }>(
        await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
          name: `rule-${uniq()}`,
          metric: "error_count",
          operator: "gt",
          threshold: 2,
          windowSeconds: 3600,
        }),
      );

      expect(created.metric).toBe("error_count");
      expect(created.operator).toBe("gt");
      expect(created.threshold).toBe(2);
      expect(created.windowSeconds).toBe(3600);
      expect(created.channelIds).toEqual([]);
      expect(created.isEnabled).toBe(true);

      const list = await json<Array<{ id: string }>>(
        await apiRequest("GET", `/api/apps/${appRecord.id}/rules`),
      );
      expect(list.some((rule) => rule.id === created.id)).toBe(true);

      const patched = await json<{
        threshold: number;
        isEnabled: boolean;
      }>(
        await apiRequest(
          "PATCH",
          `/api/apps/${created.appId}/rules/${created.id}`,
          {
            threshold: 5,
            isEnabled: false,
          },
        ),
      );
      expect(patched.threshold).toBe(5);
      expect(patched.isEnabled).toBe(false);

      const removed = await apiRequest(
        "DELETE",
        `/api/apps/${created.appId}/rules/${created.id}`,
      );
      expect(removed.status).toBe(200);
    });

    it("merges concurrent PATCHes against the latest state", async () => {
      const appRecord = await startTestApp();
      const created = await json<{ id: string; appId: string }>(
        await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
          name: `race-${uniq()}`,
          metric: "latency",
          operator: "gt",
          threshold: 500,
          windowSeconds: 300,
          measurement: "duration",
          percentile: 95,
        }),
      );

      // Overlapping PATCHes touching disjoint fields: each must merge onto
      // the latest committed row instead of restoring its own pre-read.
      const [a, b] = await Promise.all([
        apiRequest("PATCH", `/api/apps/${created.appId}/rules/${created.id}`, {
          threshold: 1000,
        }),
        apiRequest("PATCH", `/api/apps/${created.appId}/rules/${created.id}`, {
          measurement: "cpu",
        }),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);

      const list = await json<
        Array<{ id: string; threshold: number; measurement: string | null }>
      >(await apiRequest("GET", `/api/apps/${appRecord.id}/rules`));
      const final = list.find((rule) => rule.id === created.id);
      expect(final?.threshold).toBe(1000);
      expect(final?.measurement).toBe("cpu");
    });

    it("is idempotent: deleting a rule twice still succeeds", async () => {
      const appRecord = await startTestApp();
      const rule = await json<{ id: string; appId: string }>(
        await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
          name: `idem-${uniq()}`,
          metric: "error_count",
          operator: "gt",
          threshold: 1,
          windowSeconds: 60,
        }),
      );
      expect(
        (await apiRequest("DELETE", `/api/apps/${rule.appId}/rules/${rule.id}`))
          .status,
      ).toBe(200);
      expect(
        (await apiRequest("DELETE", `/api/apps/${rule.appId}/rules/${rule.id}`))
          .status,
      ).toBe(200);
      expect(
        (
          await apiRequest(
            "DELETE",
            `/api/apps/${rule.appId}/rules/${crypto.randomUUID()}`,
          )
        ).status,
      ).toBe(200);
    });

    it("requires a measurement and percentile only for latency rules", async () => {
      const appRecord = await startTestApp();
      const base = {
        name: `latency-${uniq()}`,
        metric: "latency",
        operator: "gt",
        threshold: 500,
        windowSeconds: 300,
      };

      expect(
        (
          await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
            ...base,
            percentile: 95,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
            ...base,
            measurement: "duration",
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
            ...base,
            metric: "error_count",
            percentile: 95,
          })
        ).status,
      ).toBe(400);

      const created = await json<{
        appId: string;
        id: string;
        metric: string;
        measurement: string;
        percentile: number;
      }>(
        await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
          ...base,
          measurement: "duration",
          percentile: 95,
        }),
      );
      expect(created.metric).toBe("latency");
      expect(created.measurement).toBe("duration");
      expect(created.percentile).toBe(95);

      const switched = await json<{
        metric: string;
        measurement: string | null;
        percentile: number | null;
      }>(
        await apiRequest(
          "PATCH",
          `/api/apps/${created.appId}/rules/${created.id}`,
          {
            metric: "error_count",
          },
        ),
      );
      expect(switched.metric).toBe("error_count");
      expect(switched.measurement).toBeNull();
      expect(switched.percentile).toBeNull();

      await apiRequest(
        "DELETE",
        `/api/apps/${created.appId}/rules/${created.id}`,
      );
    });

    it("persists the rule's channel targets", async () => {
      const appRecord = await startTestApp();
      const other = await startTestApp();
      const channel = await json<{ id: string; name: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `target-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );
      const replacement = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `target-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );
      const foreign = await json<{ id: string }>(
        await apiRequest("POST", `/api/projects/${other.projectId}/channels`, {
          name: `target-${uniq()}`,
          type: "webhook",
          config: { url: webhookUrl },
        }),
      );

      const created = await json<{
        id: string;
        channelIds: string[];
        appId: string;
      }>(
        await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
          name: `targeted ${uniq()}`,
          metric: "error_count",
          operator: "gt",
          threshold: 1,
          windowSeconds: 300,
          channelIds: [channel.id],
        }),
      );
      expect(created.channelIds).toEqual([channel.id]);
      // The list names its channels, so the page needs no channel list.
      const [listed] = await json<{ id: string; channels: unknown }[]>(
        await apiRequest("GET", `/api/apps/${appRecord.id}/rules?limit=1`),
      );
      expect(listed).toEqual(
        expect.objectContaining({
          id: created.id,
          channels: [{ id: channel.id, name: channel.name }],
        }),
      );
      // A rule targets at most 100 channels.
      expect(
        (
          await apiRequest(
            "PATCH",
            `/api/apps/${created.appId}/rules/${created.id}`,
            { channelIds: Array.from({ length: 101 }, () => crypto.randomUUID()) },
          )
        ).status,
      ).toBe(400);

      const patched = await json<{ channelIds: string[] }>(
        await apiRequest(
          "PATCH",
          `/api/apps/${created.appId}/rules/${created.id}`,
          {
            channelIds: [replacement.id],
          },
        ),
      );
      expect(patched.channelIds).toEqual([replacement.id]);

      const cleared = await json<{ channelIds: string[] }>(
        await apiRequest(
          "PATCH",
          `/api/apps/${created.appId}/rules/${created.id}`,
          {
            channelIds: [],
          },
        ),
      );
      expect(cleared.channelIds).toEqual([]);

      // A channel from another project is rejected.
      const foreignResponse = await apiRequest(
        "PATCH",
        `/api/apps/${created.appId}/rules/${created.id}`,
        { channelIds: [foreign.id] },
      );
      expect(foreignResponse.status).toBe(400);

      const crossApp = await apiRequest(
        "PATCH",
        `/api/apps/${other.id}/rules/${created.id}`,
        { name: "moved" },
      );
      expect(crossApp.status).toBe(404);
      const crossProject = await apiRequest(
        "DELETE",
        `/api/projects/${other.projectId}/channels/${channel.id}`,
      );
      // Idempotent: a channel of another project deletes nothing, with 200.
      expect(crossProject.status).toBe(200);
      expect(
        (await alertRuleDAO.findById(created.id))?.name.startsWith("targeted"),
      ).toBe(true);
      expect(
        (await alertChannelDAO.findInProject(appRecord.projectId, channel.id))
          ?.id,
      ).toBe(channel.id);

      await apiRequest(
        "DELETE",
        `/api/apps/${created.appId}/rules/${created.id}`,
      );
    });

    it("allows duplicate rule names within the same scope", async () => {
      const appRecord = await startTestApp();
      const name = `dup-rule-${uniq()}`;
      const first = await json<{ id: string; appId: string }>(
        await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
          name,
          metric: "event_count",
          operator: "gt",
          threshold: 1,
          windowSeconds: 300,
        }),
      );

      const second = await apiRequest(
        "POST",
        `/api/apps/${appRecord.id}/rules`,
        {
          name,
          metric: "event_count",
          operator: "gt",
          threshold: 1,
          windowSeconds: 300,
        },
      );
      expect(second.status).toBe(200);

      // Keep the app scope clean for later tests.
      await apiRequest("DELETE", `/api/apps/${first.appId}/rules/${first.id}`);
      const secondId = ((await second.json()) as { id: string }).id;
      await apiRequest("DELETE", `/api/apps/${appRecord.id}/rules/${secondId}`);
    });
  });

  describe("Latency measurements", () => {
    it("lists emitted measurements and paginates them by name", async () => {
      const appRecord = await startTestApp();
      await ingestEvent(appRecord, {
        event_id: crypto.randomUUID(),
        transaction: "GET /measure",
        measurements: {
          duration: { value: 10 },
          custom_metric: { value: 5 },
        },
      });

      const names = await json<string[]>(
        await apiRequest("GET", `/api/apps/${appRecord.id}/measurements`),
      );
      expect(names).toContain("duration");
      expect(names).toContain("custom_metric");
      expect(names).not.toContain("event_count");
      expect(names).not.toContain("error_count");

      const first = await json<string[]>(
        await apiRequest(
          "GET",
          `/api/apps/${appRecord.id}/measurements?limit=1`,
        ),
      );
      expect(first).toHaveLength(1);
      const second = await json<string[]>(
        await apiRequest(
          "GET",
          `/api/apps/${appRecord.id}/measurements?limit=1&cursor=${encodeURIComponent(first[0]!)}`,
        ),
      );
      expect(second).toHaveLength(1);
      expect(second[0]! > first[0]!).toBe(true);
      // Searched by prefix, as the editor suggests while the admin types.
      expect(
        await json<string[]>(
          await apiRequest("GET", `/api/apps/${appRecord.id}/measurements?q=cust`),
        ),
      ).toEqual(["custom_metric"]);
    });
  });

  describe("Threshold evaluation on ingestion", () => {
    it("fires and delivers to a webhook when error_count breaches", async () => {
      const appRecord = await startTestApp();
      const ruleName = `error storm ${uniq()}`;

      const channel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `web-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );

      await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
        name: ruleName,
        metric: "error_count",
        operator: "gt",
        threshold: 2,
        windowSeconds: 3600,
        channelIds: [channel.id],
      });

      for (let i = 0; i < 3; i++) {
        const response = await ingestEvent(
          appRecord,
          errorEvent(crypto.randomUUID(), `boom ${i}`),
        );
        expect(response.status).toBe(200);
      }

      // Evaluation is asynchronous (fire-and-forget after ingestion).
      const bodies = await waitForWebhook(
        (body) => body.ruleName === ruleName && body.metric === "error_count",
      );
      const notification = bodies.find((body) => body.ruleName === ruleName)!;
      expect(notification.value).toBe(3);
      expect(notification.threshold).toBe(2);
      expect(notification.severity).toBe("warning");
      expect(notification.appId).toBe(appRecord.id);
    });

    it("refuses a threshold rule without a static threshold or a factor (400)", async () => {
      const appRecord = await startTestApp();
      const response = await apiRequest(
        "POST",
        `/api/apps/${appRecord.id}/rules`,
        {
          name: `bare threshold ${uniq()}`,
          metric: "error_count",
          operator: "gt",
          windowSeconds: 3600,
        },
      );
      expect(response.status).toBe(400);
    });

    it("respects the cooldown: no second delivery within the cooldown window", async () => {
      const appRecord = await startTestApp();
      const ruleName = `cooled ${uniq()}`;

      const channel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `cool-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );

      await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
        name: ruleName,
        metric: "error_count",
        operator: "gt",
        threshold: 1,
        windowSeconds: 3600,
        channelIds: [channel.id],
      });

      await ingestEvent(appRecord, errorEvent(crypto.randomUUID(), "first"));
      await ingestEvent(appRecord, errorEvent(crypto.randomUUID(), "second"));

      await waitForWebhook((body) => body.ruleName === ruleName);

      // More errors arrive, but the 1h cooldown suppresses re-notification:
      // each ingest evaluates synchronously and publishes nothing.
      const lastNotify = async () =>
        (await jsm.streams.info(STREAMS.QUEUE)).state.last_seq;
      const before = await lastNotify();
      await ingestEvent(appRecord, errorEvent(crypto.randomUUID(), "third"));
      await ingestEvent(appRecord, errorEvent(crypto.randomUUID(), "fourth"));
      expect(await lastNotify()).toBe(before);
      expect(
        webhookCalls.filter((call) => call.body.ruleName === ruleName),
      ).toHaveLength(1);
    });

    it("counts fatal events separately from errors (fatal_count)", async () => {
      const appRecord = await startTestApp();
      const ruleName = `fatal spike ${uniq()}`;

      const channel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `fatal-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );

      await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
        name: ruleName,
        metric: "fatal_count",
        operator: "gt",
        threshold: 0,
        windowSeconds: 3600,
        channelIds: [channel.id],
      });

      await ingestEvent(
        appRecord,
        errorEvent(crypto.randomUUID(), "just an error", "error"),
      );
      await ingestEvent(
        appRecord,
        errorEvent(crypto.randomUUID(), "fatal!", "fatal"),
      );

      const bodies = await waitForWebhook(
        (body) => body.ruleName === ruleName && body.metric === "fatal_count",
      );
      const notification = bodies.find((body) => body.ruleName === ruleName)!;
      expect(notification.metric).toBe("fatal_count");
      expect(notification.value).toBe(1);
    });

    it("counts distinct new issues (new_issue_count)", async () => {
      const appRecord = await startTestApp();
      const ruleName = `new issues ${uniq()}`;

      const channel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `issues-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );

      await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
        name: ruleName,
        metric: "new_issue_count",
        operator: "gt",
        threshold: 1,
        windowSeconds: 3600,
        channelIds: [channel.id],
      });

      // Seed the two issues directly: this test is about the rule counting
      // distinct new issues, not about the asynchronous NATS -> Postgres
      // tracking hop (covered by 42-hop-nats-to-pg). Relying on the consumer
      // here made the test race with any backlog on the shared stream.
      const now = new Date().toISOString();
      for (const message of ["distinct problem A", "distinct problem B"]) {
        const fingerprint = `msg:${message}`;
        await issueDAO.insert({
          appId: appRecord.id,
          fingerprint,
          firstRelease: null,
          receivedAt: now,
        });
      }
      await evaluateThresholdRules(appRecord.id, appRecord.projectId);

      const bodies = await waitForWebhook(
        (body) =>
          body.ruleName === ruleName && body.metric === "new_issue_count",
      );
      const notification = bodies.find((body) => body.ruleName === ruleName)!;
      expect(notification.metric).toBe("new_issue_count");
      expect(notification.value).toBe(2);
    });

    it("tests a channel connection", async () => {
      const appRecord = await startTestApp();
      const connection = uniq();
      const channel = await json<{ id: string; projectId: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `test-conn-${uniq()}`,
            type: "webhook",
            config: { url: `${webhookUrl}?conn=${connection}` },
          },
        ),
      );

      const response = await apiRequest(
        "POST",
        `/api/projects/${channel.projectId}/channels/${channel.id}/test`,
      );
      expect(response.status).toBe(200);

      const { result } = await json<{
        result: { ok: boolean; channelId: string; error?: string };
      }>(response);
      expect(result.ok).toBe(true);
      expect(result.channelId).toBe(channel.id);
      expect(
        webhookCalls.filter((call) => call.url.endsWith(`?conn=${connection}`)),
      ).toHaveLength(1);
    });

    it("reports a failed channel test without leaking transport detail", async () => {
      const appRecord = await startTestApp();
      const channel = await json<{ id: string; projectId: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `test-conn-fail-${uniq()}`,
            type: "webhook",
            // Allowed range, nothing listening: connection refused.
            config: { url: "http://127.0.0.1:1/hook" },
          },
        ),
      );

      const response = await apiRequest(
        "POST",
        `/api/projects/${channel.projectId}/channels/${channel.id}/test`,
      );
      expect(response.status).toBe(200);

      const { result } = await json<{
        result: { ok: boolean; error?: string };
      }>(response);
      expect(result.ok).toBe(false);
      // Generic: the upstream status/connection text must not reach callers.
      expect(result.error).toBe("delivery failed");
    });

    it("fires a traffic-drop rule (event_count below the threshold)", async () => {
      const appRecord = await startTestApp();
      const ruleName = `traffic drop ${uniq()}`;

      const channel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `traffic-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );

      await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
        name: ruleName,
        metric: "event_count",
        operator: "lt",
        threshold: 5,
        windowSeconds: 3600,
        channelIds: [channel.id],
      });

      // One event in the window — below the threshold, so the rule fires.
      await ingestEvent(appRecord, errorEvent(crypto.randomUUID(), "drop one"));

      const bodies = await waitForWebhook(
        (body) => body.ruleName === ruleName && body.metric === "event_count",
      );
      const notification = bodies.find((body) => body.ruleName === ruleName)!;
      expect(notification.metric).toBe("event_count");
      expect(notification.value).toBe(1);
    });

    it("evaluates latency percentiles from transaction measurements", async () => {
      const appRecord = await startTestApp();
      const ruleName = `slow p95 ${uniq()}`;

      const channel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `lat-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );

      await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
        name: ruleName,
        metric: "latency",
        operator: "gt",
        threshold: 400,
        windowSeconds: 3600,
        measurement: "duration",
        percentile: 95,
        channelIds: [channel.id],
      });

      // p95 of [100, 200, 300, 400, 500] (ClickHouse quantile with linear
      // interpolation) is 480.
      for (const duration of [100, 200, 300, 400, 500]) {
        await ingestEvent(
          appRecord,
          transactionEvent(crypto.randomUUID(), duration),
        );
      }

      const bodies = await waitForWebhook(
        (body) => body.ruleName === ruleName && body.metric === "latency",
      );
      const notification = bodies.find((body) => body.ruleName === ruleName)!;
      expect(notification.metric).toBe("latency");
      expect(notification.value).toBeCloseTo(480);
      expect(notification.threshold).toBe(400);
    });

    it("does not fire a below-threshold latency rule without samples", async () => {
      const appRecord = await startTestApp();
      const channel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `quiet-${uniq()}`,
            type: "webhook",
            config: { url: webhookUrl },
          },
        ),
      );
      await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
        name: `fast p95 ${uniq()}`,
        metric: "latency",
        operator: "lt",
        threshold: 50,
        windowSeconds: 3600,
        measurement: "duration",
        percentile: 95,
        channelIds: [channel.id],
      });

      // No transactions: the p95 has no value, so "below 50" is not true.
      await evaluateThresholdRules(appRecord.id, appRecord.projectId);
      const [rule] = await json<Array<{ lastTriggeredAt: string | null }>>(
        await apiRequest("GET", `/api/apps/${appRecord.id}/rules`),
      );
      expect(rule!.lastTriggeredAt).toBeNull();
    });

    it("delivers through slack and rocketchat channels via their webhook URLs", async () => {
      const appRecord = await startTestApp();
      const ruleName = `multi channel ${uniq()}`;

      const slackChannel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `slack-${uniq()}`,
            type: "slack",
            config: { webhookUrl: `${webhookUrl}?via=slack` },
          },
        ),
      );
      const rocketChannel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `rocket-${uniq()}`,
            type: "rocketchat",
            config: { webhookUrl: `${webhookUrl}?via=rocketchat` },
          },
        ),
      );

      await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
        name: ruleName,
        metric: "error_count",
        operator: "gt",
        threshold: 0,
        windowSeconds: 3600,
        channelIds: [slackChannel.id, rocketChannel.id],
      });

      await ingestEvent(
        appRecord,
        errorEvent(crypto.randomUUID(), "multi-channel failure"),
      );

      const delivered = await waitFor(
        async () =>
          webhookCalls.filter((call) =>
            String(call.body.text).includes(ruleName),
          ),
        (calls) => calls.length === 2,
      );
      expect(delivered.map((call) => new URL(call.url).search).sort()).toEqual([
        "?via=rocketchat",
        "?via=slack",
      ]);
    });

    it("evaluates even when delivery fails (email stub)", async () => {
      const appRecord = await startTestApp();

      const emailChannel = await json<{ id: string }>(
        await apiRequest(
          "POST",
          `/api/projects/${appRecord.projectId}/channels`,
          {
            name: `mail-${uniq()}`,
            type: "email",
            config: { to: "ops@example.com", from: "sentry@example.com" },
          },
        ),
      );

      const created = await json<{ id: string }>(
        await apiRequest("POST", `/api/apps/${appRecord.id}/rules`, {
          name: `mail only ${uniq()}`,
          metric: "error_count",
          operator: "gt",
          threshold: 0,
          windowSeconds: 3600,
          channelIds: [emailChannel.id],
        }),
      );

      await ingestEvent(
        appRecord,
        errorEvent(crypto.randomUUID(), "email stub test"),
      );

      // The rule is stamped as fired even though the email channel fails.
      const fired = await waitFor(
        async () => {
          const rules = await json<
            Array<{ id: string; lastTriggeredAt: string | null }>
          >(await apiRequest("GET", `/api/apps/${appRecord.id}/rules`));
          return (
            rules.find((rule) => rule.id === created.id) ?? {
              lastTriggeredAt: null,
            }
          );
        },
        (rule) => rule.lastTriggeredAt !== null,
      );
      expect(fired.lastTriggeredAt).not.toBeNull();
    });
  });
});
