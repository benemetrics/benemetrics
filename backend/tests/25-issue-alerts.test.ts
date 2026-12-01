/**
 * API Test: Issue-triggered alerting (new issue / regression)
 *
 * Covers the issue lifecycle and its alert triggers:
 *   - issues table tracking at ingestion (unique per app + fingerprint)
 *   - "new_issue" rules fire once when a fingerprint is first seen
 *   - "regression" rules fire when a resolved issue receives a new event
 *   - repeats while unresolved never re-fire; the cooldown applies per issue
 *   - app-scoped issue rules only affect their app
 *   - /api/apps/:appId/issues list/get/patch endpoints
 *   - rule CRUD validation for triggers (issue triggers reject threshold fields)
 * Runs in-process through app.handle (no listener, no port).
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  handleFetch as fetch,
  TEST_ORIGIN,
  startTestApp,
  makeApiRequest,
  issueUrl,
  uniq,
  json,
  type TestApp,
  waitFor,
  makeWebhookWaiter,
  connectTestNats,
} from "./test-helpers";
import { jetstreamManager, type JetStreamManager } from "@nats-io/jetstream";
import type { NatsConnection } from "@nats-io/transport-node";
import { STREAMS } from "../nats";
const apiRequest = makeApiRequest(() => TEST_ORIGIN);
const baseUrl = TEST_ORIGIN;

let webhookServer: any;
let webhookUrl = "";
const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
const waitForWebhook = makeWebhookWaiter(() => webhookCalls);
let nats: NatsConnection;
let jsm: JetStreamManager;

// Issue alerts are published inside the ingestion transaction, so once the
// issue state is visible every alert for it is in the QUEUE stream (which
// carries only notifications): an unchanged last sequence proves no firing.
async function notifySeq(): Promise<number> {
  return (await jsm.streams.info(STREAMS.QUEUE)).state.last_seq;
}

async function ingestEvent(
  t: TestApp,
  event: Record<string, unknown>,
): Promise<Response> {
  return fetch(
    `${baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(t.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    },
  );
}

function errorEvent(message: string, level = "error"): Record<string, unknown> {
  return { event_id: crypto.randomUUID(), level, message, environment: "test" };
}

interface IssueDto {
  id: string;
  appId: string;
  fingerprint: string;
  title: string;
  culprit: string | null;
  level: string;
  type: string;
  firstRelease: string | null;
  lastRelease: string | null;
  status: string;
  eventCount: number;
  latestEventId: string | null;
}

async function listIssues(appId: string, status?: string): Promise<IssueDto[]> {
  const query = issueUrl(appId, status ? { statuses: [status] } : {});
  return (await json<{ data: IssueDto[] }>(await apiRequest("GET", query)))
    .data;
}

async function makeChannel(projectId: string): Promise<{ id: string }> {
  return json<{ id: string }>(
    await apiRequest("POST", `/api/projects/${projectId}/channels`, {
      name: `issue-web-${uniq()}`,
      type: "webhook",
      config: { url: webhookUrl },
    }),
  );
}

describe("Issue alerting (new issue / regression)", () => {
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

  describe("Rule CRUD validation for triggers", () => {
    it("creates issue-trigger rules and reports null threshold fields", async () => {
      const t = await startTestApp();
      const created = await json<{
        appId: string;
        id: string;
        trigger: string;
        metric: string | null;
        operator: string | null;
        threshold: number | null;
        windowSeconds: number | null;
      }>(
        await apiRequest("POST", `/api/apps/${t.id}/rules`, {
          name: `new issue rule ${uniq()}`,
          trigger: "new_issue",
        }),
      );

      expect(created.trigger).toBe("new_issue");
      expect(created.metric).toBeNull();
      expect(created.operator).toBeNull();
      expect(created.threshold).toBeNull();
      expect(created.windowSeconds).toBeNull();

      await apiRequest(
        "DELETE",
        `/api/apps/${created.appId}/rules/${created.id}`,
      );
    });

    it("defaults to the threshold trigger when omitted (backward compatible)", async () => {
      const t = await startTestApp();
      const created = await json<{
        id: string;
        trigger: string;
        appId: string;
      }>(
        await apiRequest("POST", `/api/apps/${t.id}/rules`, {
          name: `legacy rule ${uniq()}`,
          metric: "error_count",
          operator: "gt",
          threshold: 1,
          windowSeconds: 300,
        }),
      );
      expect(created.trigger).toBe("threshold");
      await apiRequest(
        "DELETE",
        `/api/apps/${created.appId}/rules/${created.id}`,
      );
    });

    it("rejects issue triggers carrying threshold fields (400)", async () => {
      const t = await startTestApp();
      const response = await apiRequest("POST", `/api/apps/${t.id}/rules`, {
        name: `bad issue rule ${uniq()}`,
        trigger: "new_issue",
        metric: "error_count",
        operator: "gt",
        threshold: 1,
        windowSeconds: 300,
      });
      expect(response.status).toBe(400);
    });

    it("rejects threshold rules missing metric fields (400)", async () => {
      const t = await startTestApp();
      const response = await apiRequest("POST", `/api/apps/${t.id}/rules`, {
        name: `incomplete rule ${uniq()}`,
        trigger: "threshold",
        operator: "gt",
        threshold: 1,
        windowSeconds: 300,
      });
      expect(response.status).toBe(400);
    });

    it("switches a rule to an issue trigger and back (PATCH)", async () => {
      const t = await startTestApp();
      const created = await json<{ id: string; appId: string }>(
        await apiRequest("POST", `/api/apps/${t.id}/rules`, {
          name: `switch rule ${uniq()}`,
          metric: "error_count",
          operator: "gt",
          threshold: 1,
          windowSeconds: 300,
        }),
      );

      const switched = await json<{
        trigger: string;
        metric: string | null;
        windowSeconds: number | null;
      }>(
        await apiRequest(
          "PATCH",
          `/api/apps/${created.appId}/rules/${created.id}`,
          {
            trigger: "regression",
          },
        ),
      );
      expect(switched.trigger).toBe("regression");
      expect(switched.metric).toBeNull();
      expect(switched.windowSeconds).toBeNull();

      // Switching back without the metric fields fails...
      const backInvalid = await apiRequest(
        "PATCH",
        `/api/apps/${created.appId}/rules/${created.id}`,
        { trigger: "threshold" },
      );
      expect(backInvalid.status).toBe(400);

      // ...but with them it succeeds.
      const back = await json<{ trigger: string; metric: string | null }>(
        await apiRequest(
          "PATCH",
          `/api/apps/${created.appId}/rules/${created.id}`,
          {
            trigger: "threshold",
            metric: "error_count",
            operator: "gt",
            threshold: 2,
            windowSeconds: 600,
          },
        ),
      );
      expect(back.trigger).toBe("threshold");
      expect(back.metric).toBe("error_count");

      await apiRequest(
        "DELETE",
        `/api/apps/${created.appId}/rules/${created.id}`,
      );
    });
  });

  describe("New-issue trigger", () => {
    it("fires once on first occurrence and tracks the issue", async () => {
      const t = await startTestApp();
      const ruleName = `new issue ${uniq()}`;
      const channel = await makeChannel(t.projectId);

      await apiRequest("POST", `/api/apps/${t.id}/rules`, {
        name: ruleName,
        trigger: "new_issue",
        channelIds: [channel.id],
      });

      const message = `brand new problem ${uniq()}`;
      await ingestEvent(t, errorEvent(message));

      const bodies = await waitForWebhook(
        (b) => b.ruleName === ruleName && b.trigger === "new_issue",
      );
      const notification = bodies.find((b) => b.ruleName === ruleName)!;
      expect((notification.issue as { title: string }).title).toBe(message);

      const issues = await waitFor(
        () => listIssues(t.id),
        (rows) => rows.length === 1 && rows[0]?.eventCount === 1,
      );
      expect(issues.length).toBe(1);
      expect(issues[0]!.fingerprint).toBe(`msg:${message}`);
      expect(issues[0]!.title).toBe(message);
      expect(issues[0]!.status).toBe("unresolved");
      expect(issues[0]!.eventCount).toBe(1);

      const fetched = await json<IssueDto>(
        await apiRequest("GET", `/api/apps/${t.id}/issues/${issues[0]!.id}`),
      );
      expect(fetched.id).toBe(issues[0]!.id);
    });

    it("records repeats without re-firing while the issue is unresolved", async () => {
      const t = await startTestApp();
      const ruleName = `repeat rule ${uniq()}`;
      const channel = await makeChannel(t.projectId);

      await apiRequest("POST", `/api/apps/${t.id}/rules`, {
        name: ruleName,
        trigger: "new_issue",
        channelIds: [channel.id],
      });

      const message = `repeating problem ${uniq()}`;
      await ingestEvent(t, errorEvent(message));

      await waitFor(
        () => listIssues(t.id),
        (issues) => issues.length === 1 && issues[0]!.eventCount === 1,
      );
      const before = await notifySeq();
      await ingestEvent(t, errorEvent(message));
      await ingestEvent(t, errorEvent(message));

      const issues = await waitFor(
        () => listIssues(t.id),
        (data) => data[0]?.eventCount === 3,
      );
      expect(issues[0]!.status).toBe("unresolved");
      expect(await notifySeq()).toBe(before);
      await waitForWebhook((b) => b.ruleName === ruleName);
      expect(
        webhookCalls.filter((call) => call.body.ruleName === ruleName),
      ).toHaveLength(1);
    });

    it("does not fire for a regression rule when the issue is first created", async () => {
      const t = await startTestApp();
      const ruleName = `strict regression ${uniq()}`;
      const channel = await makeChannel(t.projectId);

      await apiRequest("POST", `/api/apps/${t.id}/rules`, {
        name: ruleName,
        trigger: "regression",
        channelIds: [channel.id],
      });

      const before = await notifySeq();
      await ingestEvent(t, errorEvent(`never regressed ${uniq()}`));

      await waitFor(
        () => listIssues(t.id),
        (issues) => issues.length === 1,
      );
      expect(await notifySeq()).toBe(before);
    });
  });

  describe("Regression trigger", () => {
    it("fires when a resolved issue receives a new event, then not again while unresolved", async () => {
      const t = await startTestApp();
      const ruleName = `regression rule ${uniq()}`;
      const channel = await makeChannel(t.projectId);

      await apiRequest("POST", `/api/apps/${t.id}/rules`, {
        name: ruleName,
        trigger: "regression",
        channelIds: [channel.id],
      });

      const message = `regressed problem ${uniq()}`;
      await ingestEvent(t, errorEvent(message));

      const [issue] = await waitFor(
        () => listIssues(t.id),
        (issues) => issues.length === 1,
      );
      expect(issue!.status).toBe("unresolved");

      const resolved = await json<IssueDto>(
        await apiRequest("PATCH", `/api/apps/${t.id}/issues/${issue!.id}`, {
          status: "resolved",
        }),
      );
      expect(resolved.status).toBe("resolved");

      await ingestEvent(t, errorEvent(message));

      const bodies = await waitForWebhook(
        (b) => b.ruleName === ruleName && b.trigger === "regression",
      );
      const notification = bodies.find((b) => b.ruleName === ruleName)!;
      expect((notification.issue as { title: string }).title).toBe(message);

      const reopened = await waitFor(
        () => listIssues(t.id),
        (issues) =>
          issues[0]?.status === "unresolved" && issues[0]?.eventCount === 2,
      );
      expect(reopened[0]!.eventCount).toBe(2);

      // A further event on the still-unresolved issue must not re-fire.
      const before = await notifySeq();
      await ingestEvent(t, errorEvent(message));
      await waitFor(
        () => listIssues(t.id),
        (issues) => issues[0]?.eventCount === 3,
      );
      expect(await notifySeq()).toBe(before);
      expect(
        webhookCalls.filter((call) => call.body.ruleName === ruleName),
      ).toHaveLength(1);
    });

    it("fires every regression of every issue", async () => {
      const t = await startTestApp();
      const ruleName = `every regression ${uniq()}`;
      const channel = await makeChannel(t.projectId);

      await apiRequest("POST", `/api/apps/${t.id}/rules`, {
        name: ruleName,
        trigger: "regression",
        channelIds: [channel.id],
      });

      const regress = async (message: string, times: number) => {
        await ingestEvent(t, errorEvent(message));
        const issues = await waitFor(
          () => listIssues(t.id),
          (rows) =>
            rows.some((issue) => issue.fingerprint === `msg:${message}`),
        );
        const issue = issues.find(
          (row) => row.fingerprint === `msg:${message}`,
        )!;
        for (let i = 1; i <= times; i++) {
          await apiRequest("PATCH", `/api/apps/${t.id}/issues/${issue.id}`, {
            status: "resolved",
          });
          await ingestEvent(t, errorEvent(message));
          await waitForWebhook(
            (b) =>
              b.ruleName === ruleName &&
              (b.issue as { title: string }).title === message &&
              webhookCalls.filter(
                (call) =>
                  call.body.ruleName === ruleName &&
                  (call.body.issue as { title: string }).title === message,
              ).length >= i,
          );
        }
      };

      const messageA = `regression problem A ${uniq()}`;
      const messageB = `regression problem B ${uniq()}`;
      // A regresses twice within the hour; both fire. B fires independently.
      const before = await notifySeq();
      await regress(messageA, 2);
      await regress(messageB, 1);

      expect(await notifySeq()).toBe(before + 3);
      const fired = webhookCalls.filter(
        (call) => call.body.ruleName === ruleName,
      );
      expect(
        fired.map((call) => (call.body.issue as { title: string }).title),
      ).toEqual([messageA, messageA, messageB]);
    });

    it("scopes issue rules to their app", async () => {
      const appA = await startTestApp();
      const appB = await startTestApp();
      const ruleName = `app scoped issue rule ${uniq()}`;
      const channel = await makeChannel(appA.projectId);

      await apiRequest("POST", `/api/apps/${appA.id}/rules`, {
        name: ruleName,
        trigger: "new_issue",
        channelIds: [channel.id],
      });

      const message = `scoped problem ${uniq()}`;
      const before = await notifySeq();
      await ingestEvent(appB, errorEvent(message));
      await waitFor(
        () => listIssues(appB.id),
        (issues) => issues.length === 1,
      );
      expect(await notifySeq()).toBe(before);

      await ingestEvent(appA, errorEvent(message));
      await waitForWebhook((b) => b.ruleName === ruleName);
      expect(
        webhookCalls.filter((call) => call.body.ruleName === ruleName),
      ).toHaveLength(1);
    });
  });

  describe("Issues endpoints", () => {
    it("projects the occurrence's title, culprit, level, type and release", async () => {
      const t = await startTestApp();
      const message = `projected ${uniq()}`;

      const ingestRes = await ingestEvent(t, {
        event_id: crypto.randomUUID(),
        level: "warning",
        message,
        release: "1.2.3",
        exception: {
          values: [
            {
              type: "TypeError",
              value: "cannot read id",
              stacktrace: {
                frames: [
                  {
                    filename: "app.js",
                    lineno: 12,
                    function: "boom",
                    in_app: true,
                  },
                ],
              },
            },
          ],
        },
      });
      expect(ingestRes.status).toBe(200);

      const issues = await waitFor(
        async () =>
          json<{ data: IssueDto[] }>(
            await apiRequest("GET", issueUrl(t.id, {})),
          ),
        (body) => body.data.length === 1,
      );

      const issue = issues.data[0]!;
      expect(issue.title).toBe("TypeError: cannot read id");
      expect(issue.culprit).toBe("app.js:12");
      expect(issue.level).toBe("warning");
      expect(issue.type).toBe("error");
      expect(issue.firstRelease).toBe("1.2.3");
      expect(issue.lastRelease).toBe("1.2.3");

      // A later occurrence updates the presentation and the last release,
      // but keeps the first one.
      await ingestEvent(t, {
        event_id: crypto.randomUUID(),
        level: "error",
        message: `${message} again`,
        release: "1.3.0",
        exception: {
          values: [
            {
              type: "TypeError",
              value: "still broken",
              stacktrace: {
                frames: [
                  {
                    filename: "app.js",
                    lineno: 20,
                    function: "boom",
                    in_app: true,
                  },
                ],
              },
            },
          ],
        },
      });

      const updated = await waitFor(
        async () =>
          json<{ data: IssueDto[] }>(
            await apiRequest("GET", issueUrl(t.id, {})),
          ),
        (body) => body.data[0]?.lastRelease === "1.3.0",
      );
      expect(updated.data[0]!.firstRelease).toBe("1.2.3");
      expect(updated.data[0]!.level).toBe("error");
      expect(updated.data[0]!.culprit).toBe("app.js:20");
    });

    it("rejects an unauthenticated issues request (401)", async () => {
      const response = await apiRequest(
        "GET",
        `/api/apps/${crypto.randomUUID()}/issues`,
        undefined,
        "",
      );
      expect(response.status).toBe(401);
    });

    it("404s unknown issues and rejects unknown list filters", async () => {
      const t = await startTestApp();
      const missing = await apiRequest(
        "GET",
        `/api/apps/${t.id}/issues/${crypto.randomUUID()}`,
      );
      expect(missing.status).toBe(404);

      const badFilter = await apiRequest(
        "GET",
        `/api/apps/${t.id}/issues?bogus=true`,
      );
      expect(badFilter.status).toBe(400);

      // An unknown app is out of scope.
      const unknownApp = await apiRequest(
        "GET",
        issueUrl(crypto.randomUUID(), {}),
      );
      expect(unknownApp.status).toBe(404);

      const badPatch = await apiRequest(
        "PATCH",
        `/api/apps/${t.id}/issues/${crypto.randomUUID()}`,
        {
          status: "closed",
        },
      );
      expect(badPatch.status).toBe(400);

      const missingPatch = await apiRequest(
        "PATCH",
        `/api/apps/${t.id}/issues/${crypto.randomUUID()}`,
        { status: "resolved" },
      );
      expect(missingPatch.status).toBe(404);
    });

    it("filters by status and app", async () => {
      const t = await startTestApp();
      const other = await startTestApp();

      const message = `filterable problem ${uniq()}`;
      await ingestEvent(t, errorEvent(message));
      await ingestEvent(other, errorEvent(`other app problem ${uniq()}`));

      const [issue] = await waitFor(
        () => listIssues(t.id),
        (issues) => issues.length === 1,
      );

      const unresolved = await listIssues(t.id, "unresolved");
      expect(unresolved.map((i) => i.id)).toEqual([issue!.id]);

      await apiRequest("PATCH", `/api/apps/${t.id}/issues/${issue!.id}`, {
        status: "resolved",
      });
      expect((await listIssues(t.id, "resolved")).map((i) => i.id)).toEqual([
        issue!.id,
      ]);
      expect((await listIssues(t.id, "unresolved")).length).toBe(0);

      // The other app's issue is not listed for this app.
      const otherIssues = await listIssues(other.id);
      expect(otherIssues.length).toBe(1);
      expect(otherIssues[0]!.fingerprint).not.toBe(issue!.fingerprint);
    });

    it("exposes the latest stored event id for drill-down", async () => {
      const t = await startTestApp();
      const message = `latest event problem ${uniq()}`;
      const firstId = crypto.randomUUID();
      const secondId = crypto.randomUUID();

      await ingestEvent(t, { ...errorEvent(message), event_id: firstId });
      const [issue] = await waitFor(
        () => listIssues(t.id),
        (issues) => issues.length === 1,
      );
      expect(issue!.latestEventId).toBe(firstId);

      await ingestEvent(t, { ...errorEvent(message), event_id: secondId });
      const updated = await waitFor(
        () => listIssues(t.id),
        (issues) => issues[0]?.latestEventId === secondId,
      );
      expect(updated[0]!.latestEventId).toBe(secondId);

      const fetched = await json<IssueDto>(
        await apiRequest("GET", `/api/apps/${t.id}/issues/${issue!.id}`),
      );
      expect(fetched.latestEventId).toBe(secondId);
    });

    it("searches issues by title and fingerprint", async () => {
      const t = await startTestApp();
      const message = `wombat overflow ${uniq()}`;
      const exception = {
        event_id: crypto.randomUUID(),
        level: "error",
        exception: {
          values: [
            {
              type: "ZodError",
              value: "bad input",
              stacktrace: {
                frames: [
                  {
                    filename: "src/checkout/cart.ts",
                    function: "validateCart",
                  },
                ],
              },
            },
          ],
        },
      };

      await ingestEvent(t, errorEvent(message));
      await ingestEvent(t, exception);
      await waitFor(
        () => listIssues(t.id),
        (issues) => issues.length === 2,
      );

      const byTitle = await json<{ data: IssueDto[] }>(
        await apiRequest("GET", issueUrl(t.id, { text: ["wombat overflow"] })),
      );
      expect(byTitle.data.map((issue) => issue.title)).toEqual([message]);

      // The frame-derived fingerprint matches even though the title does not.
      const byFingerprint = await json<{ data: IssueDto[] }>(
        await apiRequest("GET", issueUrl(t.id, { text: ["validateCart"] })),
      );
      expect(byFingerprint.data.length).toBe(1);
      expect(byFingerprint.data[0]!.fingerprint).toBe(
        "ZodError@src/checkout/cart.ts:validateCart",
      );

      const noHits = await json<{ data: IssueDto[] }>(
        await apiRequest(
          "GET",
          issueUrl(t.id, { text: ["nothing-matches-this"] }),
        ),
      );
      expect(noHits.data.length).toBe(0);
    });

    it("fingerprints the crash frame (SDKs send frames oldest-first)", async () => {
      const t = await startTestApp();
      const exceptionFor = (entry: string) => ({
        type: "TypeError",
        value: "cannot checkout",
        stacktrace: {
          frames: [
            { filename: entry, function: "bootstrap", in_app: true },
            { filename: "src/cart.ts", function: "checkout", in_app: true },
            {
              filename: "node_modules/payments-sdk.js",
              function: "charge",
              in_app: false,
            },
          ],
        },
      });

      await ingestEvent(t, {
        event_id: crypto.randomUUID(),
        level: "error",
        exception: { values: [exceptionFor("src/entry.ts")] },
      });

      const issues = await waitFor(
        () => listIssues(t.id),
        (list) => list.length === 1,
      );
      expect(issues[0]!.fingerprint).toBe("TypeError@src/cart.ts:checkout");
      expect(issues[0]!.title).toBe("TypeError: cannot checkout");

      // The same crash frame reached through a different outer caller
      // stays in the same issue (the outermost frame must not drive the
      // fingerprint).
      await ingestEvent(t, {
        event_id: crypto.randomUUID(),
        level: "error",
        exception: { values: [exceptionFor("src/retry-entry.ts")] },
      });
      const grouped = await waitFor(
        () => listIssues(t.id),
        (list) => list[0]?.eventCount === 2,
      );
      expect(grouped.length).toBe(1);
    });
  });
});
