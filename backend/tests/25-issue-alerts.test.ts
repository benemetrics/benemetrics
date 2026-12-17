/**
 * Integration: issues end to end — ingest, NATS, the consumer's issue
 * tracking in Postgres, the alert job's webhook, and the issue list's
 * ClickHouse projection. The tracking, firing and list merge are unit
 * tested (backend/unit/issues.test.ts), their queries in db/tests.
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
} from "./test-helpers";
const apiRequest = makeApiRequest(() => TEST_ORIGIN);

let webhookServer: ReturnType<typeof Bun.serve>;
let webhookUrl = "";
const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
const waitForWebhook = makeWebhookWaiter(() => webhookCalls);

async function ingestEvent(
  t: TestApp,
  event: Record<string, unknown>,
): Promise<Response> {
  return fetch(
    `${TEST_ORIGIN}/api/1/store/?sentry_key=${encodeURIComponent(t.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    },
  );
}

function errorEvent(message: string): Record<string, unknown> {
  return {
    event_id: crypto.randomUUID(),
    level: "error",
    message,
    environment: "test",
  };
}

interface IssueDto {
  id: string;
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

async function listIssues(
  appId: string,
  filter: Parameters<typeof issueUrl>[1] = {},
): Promise<IssueDto[]> {
  return (
    await json<{ data: IssueDto[] }>(
      await apiRequest("GET", issueUrl(appId, filter)),
    )
  ).data;
}

async function ruleFor(t: TestApp, trigger: "new_issue" | "regression") {
  const connection = await json<{ id: string }>(
    await apiRequest("POST", "/api/settings/alert-connections", {
      name: `issue-web-${uniq()}`,
      type: "webhook",
      secrets: { url: webhookUrl },
    }),
  );
  const channel = await json<{ id: string }>(
    await apiRequest("POST", `/api/projects/${t.projectId}/channels`, {
      name: `issue-web-${uniq()}`,
      connectionId: connection.id,
    }),
  );
  const name = `${trigger} ${uniq()}`;
  await apiRequest("POST", `/api/apps/${t.id}/rules`, {
    name,
    trigger,
    channelIds: [channel.id],
  });
  return name;
}

const firings = (ruleName: string) =>
  webhookCalls.filter((call) => call.body.ruleName === ruleName);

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

describe("Issue alerting", () => {
  it("opens an issue on its first event and alerts the new-issue rule once", async () => {
    const t = await startTestApp();
    const ruleName = await ruleFor(t, "new_issue");
    const message = `brand new problem ${uniq()}`;

    await ingestEvent(t, errorEvent(message));
    const [notification] = await waitForWebhook(
      (b) => b.ruleName === ruleName && b.trigger === "new_issue",
    );
    expect((notification!.issue as { title: string }).title).toBe(message);

    await ingestEvent(t, errorEvent(message));
    const [issue] = await waitFor(
      () => listIssues(t.id),
      (rows) => rows[0]?.eventCount === 2,
    );
    expect(issue).toMatchObject({
      fingerprint: `msg:${message}`,
      title: message,
      status: "unresolved",
    });
    expect(
      await json<IssueDto>(
        await apiRequest("GET", `/api/apps/${t.id}/issues/${issue!.id}`),
      ),
    ).toMatchObject({ id: issue!.id, eventCount: 2 });
    expect(firings(ruleName)).toHaveLength(1);
  });

  it("alerts the regression rule when a resolved issue gets a new event", async () => {
    const t = await startTestApp();
    const ruleName = await ruleFor(t, "regression");
    const message = `regressed problem ${uniq()}`;

    await ingestEvent(t, errorEvent(message));
    const [issue] = await waitFor(
      () => listIssues(t.id),
      (rows) => rows.length === 1,
    );
    expect(firings(ruleName)).toHaveLength(0);
    await apiRequest("PATCH", `/api/apps/${t.id}/issues/${issue!.id}`, {
      status: "resolved",
    });

    await ingestEvent(t, errorEvent(message));
    await waitForWebhook(
      (b) => b.ruleName === ruleName && b.trigger === "regression",
    );
    const [reopened] = await waitFor(
      () => listIssues(t.id),
      (rows) => rows[0]?.eventCount === 2,
    );
    expect(reopened!.status).toBe("unresolved");
    expect(firings(ruleName)).toHaveLength(1);
  });
});

describe("Issue projection", () => {
  it("projects the latest occurrence and keeps the first release", async () => {
    const t = await startTestApp();
    const occurrence = (
      eventId: string,
      level: string,
      release: string,
      value: string,
      lineno: number,
    ) => ({
      event_id: eventId,
      level,
      release,
      exception: {
        values: [
          {
            type: "TypeError",
            value,
            stacktrace: {
              frames: [
                { filename: "app.js", lineno, function: "boom", in_app: true },
              ],
            },
          },
        ],
      },
    });
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];

    expect(
      (
        await ingestEvent(
          t,
          occurrence(first, "warning", "1.2.3", "cannot read id", 12),
        )
      ).status,
    ).toBe(200);
    const [issue] = await waitFor(
      () => listIssues(t.id),
      (rows) => rows.length === 1,
    );
    expect(issue).toMatchObject({
      title: "TypeError: cannot read id",
      culprit: "app.js:12",
      level: "warning",
      type: "error",
      firstRelease: "1.2.3",
      lastRelease: "1.2.3",
      latestEventId: first,
    });

    await ingestEvent(
      t,
      occurrence(second, "error", "1.3.0", "still broken", 20),
    );
    const [updated] = await waitFor(
      () => listIssues(t.id),
      (rows) => rows[0]?.lastRelease === "1.3.0",
    );
    expect(updated).toMatchObject({
      firstRelease: "1.2.3",
      level: "error",
      culprit: "app.js:20",
      latestEventId: second,
    });
  });

  it("searches issues by title and by fingerprint", async () => {
    const t = await startTestApp();
    const message = `wombat overflow ${uniq()}`;

    await ingestEvent(t, errorEvent(message));
    await ingestEvent(t, {
      event_id: crypto.randomUUID(),
      level: "error",
      exception: {
        values: [
          {
            type: "ZodError",
            value: "bad input",
            stacktrace: {
              frames: [
                { filename: "src/checkout/cart.ts", function: "validateCart" },
              ],
            },
          },
        ],
      },
    });
    await waitFor(
      () => listIssues(t.id),
      (rows) => rows.length === 2,
    );

    const search = async (text: string) =>
      (await listIssues(t.id, { text: [text] })).map(
        ({ fingerprint }) => fingerprint,
      );
    expect(await search("wombat overflow")).toEqual([`msg:${message}`]);
    // The frame-derived fingerprint matches though the title does not.
    expect(await search("validateCart")).toEqual([
      "ZodError@src/checkout/cart.ts:validateCart",
    ]);
    expect(await search("nothing-matches-this")).toEqual([]);
  });
});
