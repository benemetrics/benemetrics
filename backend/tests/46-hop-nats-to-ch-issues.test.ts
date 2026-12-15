/**
 * Hop 2 (issues) — NATS -> ClickHouse issue index.
 *
 * The digests the ingest handler attached to the message become issue
 * occurrences in ClickHouse, which serve the issue list filters, the
 * occurrence drill-down and the stats.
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
} from "./test-helpers";
import type { IssueFilter } from "../domain/issue-types";
let nats: NatsConnection;
let jetstream: JetStreamClient;
const publishEventMessage = makeEventPublisher(() => jetstream);

beforeAll(async () => {
  nats = await connectTestNats();
  jetstream = createJetstream(nats);
});

afterAll(async () => {
  await nats.close();
});

function digest(eventId: string, fingerprint: string, replayId = "") {
  return {
    eventId,
    fingerprint,
    title: "Error: boom",
    culprit: "app.js:12",
    level: "error",
    type: "error",
    release: "1.2.3",
    environment: "production",
    user: "u-1",
    replayId,
  };
}

async function findIssueId(
  appId: string,
  fingerprint: string,
): Promise<string | undefined> {
  const response = await fetch(`${TEST_ORIGIN}${issueUrl(appId, {})}`, {
    headers: ADMIN_HEADERS,
  });
  const issues = (
    (await response.json()) as {
      data: Array<{ id: string; fingerprint: string }>;
    }
  ).data;
  return issues.find((entry) => entry.fingerprint === fingerprint)?.id;
}

describe("Hop 2 (issues): NATS -> ClickHouse issue index", () => {
  it("indexes the digests and serves the occurrences and the stats", async () => {
    const app = await startTestApp();
    const eventId = crypto.randomUUID();
    const fingerprint = `Error@app.js:boom-${eventId}`;

    await publishEventMessage(
      {
        id: eventId,
        projectId: app.projectId,
        appId: app.appId,
        envelopeHeader: JSON.stringify({ event_id: eventId }),
        envelopeItems: JSON.stringify([]),
        issueEvents: JSON.stringify([digest(eventId, fingerprint, "replay-1")]),
        receivedAt: new Date().toISOString(),
        type: "store",
      },
      app.projectId,
      app.appId,
    );

    // The index is filled asynchronously by the ClickHouse engine.
    const page = await waitFor(
      async () => {
        const issueId = await findIssueId(app.appId, fingerprint);
        if (!issueId) return undefined;
        const response = await fetch(
          `${TEST_ORIGIN}/api/apps/${app.appId}/issues/${issueId}/events`,
          { headers: ADMIN_HEADERS },
        );
        return (await response.json()) as { data: Array<{ eventId: string; replayId: string }> };
      },
      (result) => result !== undefined && result.data.length > 0,
      15000,
    );

    expect(page!.data).toHaveLength(1);
    expect(page!.data[0]!.eventId).toBe(eventId);
    expect(page!.data[0]!.replayId).toBe("replay-1");

    const issueId = (await findIssueId(app.appId, fingerprint))!;
    const histogram = (await (
      await fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/issues/${issueId}/histogram`,
        { headers: ADMIN_HEADERS },
      )
    ).json()) as { data: Array<{ count: number }> };
    expect(histogram.data).toHaveLength(24);
    expect(histogram.data.reduce((sum, hour) => sum + hour.count, 0)).toBe(1);

    const owner = await fetch(
      `${TEST_ORIGIN}/api/apps/${app.appId}/events/${eventId}/issue`,
      { headers: ADMIN_HEADERS },
    );
    expect(await owner.json()).toEqual({ id: issueId });
  }, 30000);

  it("paginates occurrences after the cursor instead of repeating the newest", async () => {
    const app = await startTestApp();
    const fingerprint = `Error@app.js:page-${crypto.randomUUID()}`;
    const eventIds = [crypto.randomUUID(), crypto.randomUUID()];
    const base = Date.now();
    for (const [index, eventId] of eventIds.entries()) {
      await publishEventMessage(
        {
          id: eventId,
          projectId: app.projectId,
          appId: app.appId,
          envelopeHeader: JSON.stringify({ event_id: eventId }),
          envelopeItems: JSON.stringify([]),
          issueEvents: JSON.stringify([digest(eventId, fingerprint)]),
          receivedAt: new Date(base + index * 1000).toISOString(),
          type: "store",
        },
        app.projectId,
        app.appId,
      );
    }

    const issueId = (await waitFor(
      () => findIssueId(app.appId, fingerprint),
      (id) => id !== undefined,
      15000,
    ))!;

    const occurrences = async (query: string) => {
      const response = await fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/issues/${issueId}/events?limit=1${query}`,
        { headers: ADMIN_HEADERS },
      );
      expect(response.status).toBe(200);
      return (await response.json()) as {
        data: Array<{ eventId: string }>;
      };
    };

    const first = await waitFor(
      () => occurrences(""),
      (page) => page.data[0]?.eventId === eventIds[1],
      15000,
    );
    const newest = first.data[0]!.eventId;

    const second = await occurrences(`&cursor=${newest}`);
    expect(second.data).toHaveLength(1);
    expect(second.data[0]!.eventId).toBe(eventIds[0]!);
  }, 30000);

  it("filters the issues by the level, the user and the tag", async () => {
    const app = await startTestApp();
    const publish = async (
      fingerprint: string,
      extra: Record<string, unknown>,
    ): Promise<void> => {
      const eventId = crypto.randomUUID();
      await publishEventMessage(
        {
          id: eventId,
          projectId: app.projectId,
          appId: app.appId,
          envelopeHeader: JSON.stringify({ event_id: eventId }),
          envelopeItems: JSON.stringify([]),
          issueEvents: JSON.stringify([
            { ...digest(eventId, fingerprint), ...extra },
          ]),
          receivedAt: new Date().toISOString(),
          type: "store",
        },
        app.projectId,
        app.appId,
      );
    };
    const tagged = `Error@app.js:tagged-${crypto.randomUUID()}`;
    const plain = `Error@app.js:plain-${crypto.randomUUID()}`;
    await publish(tagged, {
      level: "warning",
      user: "u-gold",
      tags: { tier: "gold" },
    });
    await publish(plain, { tags: { tier: "silver" } });

    // The consumer writes the issue and its occurrence in one transaction.
    for (const fingerprint of [tagged, plain]) {
      await waitFor(
        () => findIssueId(app.appId, fingerprint),
        (id) => id !== undefined,
        15000,
      );
    }

    const matching = async (filter: IssueFilter): Promise<string[]> => {
      const response = await fetch(
        `${TEST_ORIGIN}${issueUrl(app.appId, filter)}`,
        { headers: ADMIN_HEADERS },
      );
      expect(response.status).toBe(200);
      return (
        (await response.json()) as { data: Array<{ fingerprint: string }> }
      ).data.map((entry) => entry.fingerprint);
    };

    expect(await matching({ levels: ["warning"] })).toEqual([tagged]);
    expect(await matching({ users: ["u-gold"] })).toEqual([tagged]);
    expect(await matching({ tags: ["tier:gold"] })).toEqual([tagged]);
    expect(await matching({ tags: ["tier:silver"] })).toEqual([plain]);
  }, 30000);
});
