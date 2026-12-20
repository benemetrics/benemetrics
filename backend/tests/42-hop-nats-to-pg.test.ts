/**
 * Hop 3 — NATS -> Postgres side effects (issues + alerts).
 *
 * The side-effects consumer applies one-shot, race-safe transitions: a
 * redelivered message never creates a second issue nor re-fires a
 * `new_issue` alert. No event payload is stored in Postgres — the issue
 * row is the observable side effect.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import type { NatsConnection } from "@nats-io/transport-node";
import {
  jetstream as createJetstream,
  type JetStreamClient,
} from "@nats-io/jetstream";
import {
  ADMIN_HEADERS,
  connectTestNats,
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  waitFor,
  issueUrl,
  makeEventPublisher,
  waitForConsumerAck,
} from "./test-helpers";
import { STREAM_CONSUMERS } from "../stream-consumers";
import { issueDAO } from "db/dao/issues";
let nats: NatsConnection;
let jetstream: JetStreamClient;
const publishEventMessage = makeEventPublisher(() => jetstream);
let webhookServer: any;
let webhookUrl = "";
const webhookCalls: Array<Record<string, unknown>> = [];

beforeAll(async () => {
  nats = await connectTestNats();
  jetstream = createJetstream(nats);
  webhookServer = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const body = await request.json().catch(() => ({}));
      webhookCalls.push(body as Record<string, unknown>);
      return Response.json({ ok: true });
    },
  });
  webhookUrl = `http://localhost:${webhookServer.port}/hook`;
});

afterAll(async () => {
  webhookServer.stop();
  await nats.close();
});

async function listIssues(
  appId: string,
): Promise<
  Array<{ id: string; fingerprint: string; status: string; eventCount: number }>
> {
  const response = await fetch(`${TEST_ORIGIN}${issueUrl(appId, {})}`, {
    headers: ADMIN_HEADERS,
  });
  return (
    (await response.json()) as {
      data: Array<{
        id: string;
        fingerprint: string;
        status: string;
        eventCount: number;
      }>;
    }
  ).data;
}

describe("Hop 3: NATS -> Postgres", () => {
  it("creates the issue and fires the new_issue alert exactly once", async () => {
    const app = await startTestApp();
    const message = `hop three ${crypto.randomUUID()}`;

    const connection = (await (
      await fetch(`${TEST_ORIGIN}/api/settings/alert-connections`, {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({ name: "hop3", type: "webhook", secrets: { url: webhookUrl } }),
      })
    ).json()) as { id: string };
    const channel = (await (
      await fetch(`${TEST_ORIGIN}/api/projects/${app.projectId}/channels`, {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          name: `hop3-channel-${crypto.randomUUID().slice(0, 8)}`,
          connectionId: connection.id,
        }),
      })
    ).json()) as { id: string };
    const ruleName = `hop3 rule ${crypto.randomUUID().slice(0, 8)}`;
    await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/rules`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        name: ruleName,
        trigger: "new_issue",
        channelIds: [channel.id],
      }),
    });

    const eventId = crypto.randomUUID();
    const eventMessage = {
      id: eventId,
      projectId: app.projectId,
      appId: app.appId,
      envelopeHeader: JSON.stringify({ event_id: eventId }),
      envelopeItems: JSON.stringify([
        {
          header: { type: "event", length: 0 },
          payload: {
            event_id: eventId,
            level: "error",
            message,
            environment: "test",
          },
        },
      ]),
      receivedAt: new Date().toISOString(),
      type: "store",
    };

    await publishEventMessage(eventMessage, app.projectId, app.appId);

    const issues = await waitFor(
      () => listIssues(app.appId),
      (data) => data.length === 1,
    );
    expect(issues[0]!.fingerprint).toBe(`msg:${message}`);
    expect(issues[0]!.status).toBe("unresolved");

    await waitFor(
      () =>
        Promise.resolve(
          webhookCalls.filter((body) => body.ruleName === ruleName),
        ),
      (calls) => calls.length === 1,
    );

    // A duplicate delivery of the identical message must not create a
    // second issue nor re-fire the one-shot new_issue alert.
    const { seq } = await publishEventMessage(
      eventMessage,
      app.projectId,
      app.appId,
    );
    await waitForConsumerAck(STREAM_CONSUMERS.events, seq);

    // The message-id guard keeps the counter at 1.
    const afterRedelivery = await listIssues(app.appId);
    expect(afterRedelivery).toHaveLength(1);
    expect(afterRedelivery[0]!.eventCount).toBe(1);
    expect(
      webhookCalls.filter((body) => body.ruleName === ruleName),
    ).toHaveLength(1);
  });

  it("counts every item of a fingerprint in the message", async () => {
    const app = await startTestApp();
    const message = `hop three occurrences ${crypto.randomUUID()}`;
    const messageId = crypto.randomUUID();
    const firstEventId = crypto.randomUUID();
    const secondEventId = crypto.randomUUID();

    // Two items, one fingerprint: the transition fires once, the counter
    // grows by the occurrence count.
    await publishEventMessage(
      {
        id: messageId,
        projectId: app.projectId,
        appId: app.appId,
        envelopeHeader: JSON.stringify({ event_id: messageId }),
        envelopeItems: JSON.stringify([
          {
            header: { type: "event", length: 0 },
            payload: { event_id: firstEventId, level: "error", message },
          },
          {
            header: { type: "event", length: 0 },
            payload: { event_id: secondEventId, level: "error", message },
          },
        ]),
        receivedAt: new Date().toISOString(),
        type: "store",
      },
      app.projectId,
      app.appId,
    );

    const issues = await waitFor(
      () => listIssues(app.appId),
      (data) => data.length === 1 && data[0]!.eventCount === 2,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.eventCount).toBe(2);
    expect(issues[0]!.fingerprint).toBe(`msg:${message}`);
  });

  it("increments event_count for a later occurrence of the same fingerprint", async () => {
    const app = await startTestApp();
    const message = `hop three again ${crypto.randomUUID()}`;

    const publish = async () => {
      const eventId = crypto.randomUUID();
      await publishEventMessage(
        {
          id: eventId,
          projectId: app.projectId,
          appId: app.appId,
          envelopeHeader: JSON.stringify({ event_id: eventId }),
          envelopeItems: JSON.stringify([
            {
              header: { type: "event", length: 0 },
              payload: { event_id: eventId, level: "error", message },
            },
          ]),
          receivedAt: new Date().toISOString(),
          type: "store",
        },
        app.projectId,
        app.appId,
      );
    };

    await publish();
    await waitFor(
      () => listIssues(app.appId),
      (data) => data.length === 1 && data[0]!.eventCount === 1,
    );

    // A distinct message for the same fingerprint is a real occurrence.
    await publish();
    const issues = await waitFor(
      () => listIssues(app.appId),
      (data) => data.length === 1 && data[0]!.eventCount === 2,
    );
    expect(issues[0]!.eventCount).toBe(2);
  });

  it("sorts the issues by the distinct-user count synced from the index", async () => {
    const app = await startTestApp();
    const base = crypto.randomUUID();
    const publish = async (fingerprint: string, user: string | null) => {
      const eventId = crypto.randomUUID();
      await publishEventMessage(
        {
          id: eventId,
          projectId: app.projectId,
          appId: app.appId,
          envelopeHeader: JSON.stringify({ event_id: eventId }),
          envelopeItems: JSON.stringify([]),
          issueEvents: JSON.stringify([
            {
              eventId,
              fingerprint,
              title: `Error ${base}`,
              culprit: "app.js:1",
              level: "error",
              type: "error",
              release: "1.0.0",
              environment: "test",
              user,
            },
          ]),
          receivedAt: new Date().toISOString(),
          type: "store",
        },
        app.projectId,
        app.appId,
      );
    };

    // Fingerprint A sees three distinct users; B one; C none.
    const fingerprintA = `usersA ${base}`;
    const fingerprintB = `usersB ${base}`;
    const userless = `usersC ${base}`;
    for (const user of ["u-1", "u-2", "u-3"]) await publish(fingerprintA, user);
    await publish(fingerprintB, "u-1");
    await publish(userless, null);

    const page = await waitFor(
      async () => {
        const response = await fetch(
          `${TEST_ORIGIN}${issueUrl(app.appId, {}, { sort: "users" })}`,
          { headers: ADMIN_HEADERS },
        );
        return (await response.json()) as {
          meta: { sort: string };
          data: Array<{ fingerprint: string; userCount: number }>;
        };
      },
      // The read syncs the counts and then orders on them; the sync is a
      // set value, so a repeat read converges even if the index lags.
      (result) => {
        if (result?.meta?.sort !== "users") return false;
        if (!result?.data || result.data.length < 3) return false;
        return result.data.some(
          (row) => row.fingerprint === fingerprintA && row.userCount === 3,
        );
      },
      20000,
    );
    expect(page.meta.sort).toBe("users");
    const byFingerprint = new Map(
      page.data.map((row) => [row.fingerprint, row.userCount]),
    );
    expect(byFingerprint.get(fingerprintA)).toBe(3);
    expect(byFingerprint.get(fingerprintB)).toBe(1);
    expect(byFingerprint.get(userless)).toBe(0);
    // The most-users issue comes first.
    expect(page.data[0]!.fingerprint).toBe(fingerprintA);
  });
});

describe("Hop 3 — regressions", () => {
  it("records a regression under the release an envelope's events carry", async () => {
    const app = await startTestApp();
    const fingerprint = `regression ${crypto.randomUUID()}`;
    const publish = async (releases: Array<string | null>) => {
      const id = crypto.randomUUID();
      await publishEventMessage(
        {
          id,
          projectId: app.projectId,
          appId: app.appId,
          envelopeHeader: JSON.stringify({ event_id: id }),
          envelopeItems: JSON.stringify([]),
          issueEvents: JSON.stringify(
            releases.map((release) => ({
              eventId: crypto.randomUUID(),
              fingerprint,
              title: "Regression",
              culprit: "app.js:1",
              level: "error",
              type: "error",
              release,
              environment: "test",
              user: null,
            })),
          ),
          receivedAt: new Date().toISOString(),
          type: "store",
        },
        app.projectId,
        app.appId,
      );
    };

    await publish(["1.0.0"]);
    const [issue] = await waitFor(
      () => listIssues(app.appId),
      (data) => data.length === 1,
    );
    const resolved = await fetch(
      `${TEST_ORIGIN}/api/apps/${app.appId}/issues/${issue!.id}`,
      {
        method: "PATCH",
        headers: { ...ADMIN_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "resolved" }),
      },
    );
    expect(resolved.status).toBe(200);

    // The envelope's first event for the issue carries no release.
    await publish([null, "2.0.0"]);
    await waitFor(
      () => listIssues(app.appId),
      (data) => data[0]?.status === "unresolved",
    );
    const [state] = await issueDAO.findReleaseStates(app.appId, [fingerprint]);
    expect(state?.regressedReleases).toEqual(["2.0.0"]);
  });
});
