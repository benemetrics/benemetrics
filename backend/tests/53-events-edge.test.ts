/**
 * API Test: event read/ingest edge branches.
 *
 * Covers the branches not exercised by the happy-path hop tests:
 *   - store/envelope malformed bodies
 *   - feedback-only detail payloads and corrupt stored envelopes
 *   - the events feed scoped to the app in the path
 *   - DSN resolution by the public key alone (the path segment is ignored)
 *   - replay read path when object storage is unavailable / the row is unscoped
 *
 * Runs in-process through `app.handle` (no listener, no port).
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { eventsDAO } from "clickhouse";
import { objectStore, replayObjectPrefix } from "../domain/ingest";
import {
  ADMIN_HEADERS,
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  waitFor,
  waitForStoredEvent,
  type TestApp,
  uniq,
} from "./test-helpers";

let app: TestApp;
let secondApp: { id: string; publicKey: string };

interface EventRow {
  id: string;
  itemTypes: string[];
  event: Record<string, unknown> | null;
  feedback: unknown;
}

async function listEvents(appId: string, query: string): Promise<EventRow[]> {
  const response = await fetch(
    `${TEST_ORIGIN}/api/apps/${appId}/events?${query}`,
    {
      headers: ADMIN_HEADERS,
    },
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: EventRow[] }).data;
}

async function seed(
  event: Omit<
    Parameters<typeof eventsDAO.insert>[0][number],
    "receivedAt" | "release"
  > & {
    receivedAt?: string;
    release?: string;
  },
): Promise<void> {
  await eventsDAO.insert([
    { release: "", receivedAt: new Date().toISOString(), ...event },
  ]);
}

beforeAll(async () => {
  app = await startTestApp();
  const response = await fetch(
    `${TEST_ORIGIN}/api/projects/${app.projectId}/apps`,
    {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: `Second-${uniq()}`, platform: "frontend" }),
    },
  );
  expect(response.status).toBe(200);
  secondApp = (await response.json()) as typeof secondApp;
});

describe("Malformed ingest bodies", () => {
  it("rejects invalid store JSON with 400", async () => {
    const response = await fetch(
      `${TEST_ORIGIN}/api/1/store/?sentry_key=${encodeURIComponent(app.publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not json",
      },
    );
    expect(response.status).toBe(400);
  });

  it("rejects an empty or malformed envelope with 400", async () => {
    const url = `${TEST_ORIGIN}/api/1/envelope/?sentry_key=${encodeURIComponent(app.publicKey)}`;

    for (const body of ["", "not json\n{}"]) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body,
      });
      expect(response.status).toBe(400);
    }
  });
});

describe("Event detail edge payloads", () => {
  it("returns a feedback-only item's payload", async () => {
    const eventId = crypto.randomUUID();
    const payload = {
      event_id: eventId,
      level: "info",
      message: `feedback-${uniq()}`,
      feedback: "useful",
    };
    await seed({
      id: eventId,
      projectId: app.projectId,
      appId: app.appId,
      envelopeHeader: JSON.stringify({ event_id: eventId }),
      envelopeItems: JSON.stringify([
        { header: { type: "feedback", length: 0 }, payload },
      ]),
    });

    const detail = await waitFor(
      async () => {
        const response = await fetch(
          `${TEST_ORIGIN}/api/apps/${app.appId}/events/${eventId}`,
          {
            headers: ADMIN_HEADERS,
          },
        );
        return response;
      },
      (response) => response.status === 200,
    );
    expect(await detail.json()).toEqual(payload);

    const listed = await waitFor(
      () =>
        listEvents(
          app.appId,
          `limit=100&since=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}`,
        ),
      (rows) => rows.some((row) => row.id === eventId),
    );
    const row = listed.find((entry) => entry.id === eventId)!;
    expect(row.itemTypes).toEqual(["feedback"]);
    expect(row.feedback).toEqual(payload);
  });

  it("404s a stored row whose envelope is corrupt", async () => {
    const eventId = crypto.randomUUID();
    await seed({
      id: eventId,
      projectId: app.projectId,
      appId: app.appId,
      envelopeHeader: "not-json",
      envelopeItems: "not-json",
    });

    const detail = await fetch(
      `${TEST_ORIGIN}/api/apps/${app.appId}/events/${eventId}`,
      {
        headers: ADMIN_HEADERS,
      },
    );
    expect(detail.status).toBe(404);

    // The list keeps the row but cannot project any item type.
    const listed = await waitFor(
      () =>
        listEvents(
          app.appId,
          `limit=100&since=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}`,
        ),
      (rows) => rows.some((row) => row.id === eventId),
    );
    const row = listed.find((entry) => entry.id === eventId)!;
    expect(row.itemTypes).toEqual([]);
    expect(row.event).toBeNull();
  });
});

describe("Events feed filtering", () => {
  it("scopes the feed to the app in the path", async () => {
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();
    const payload = (eventId: string) => ({
      event_id: eventId,
      level: "error",
      message: `filter-${uniq()}`,
    });
    await seed({
      id: firstId,
      projectId: app.projectId,
      appId: app.appId,
      envelopeHeader: JSON.stringify({ event_id: firstId }),
      envelopeItems: JSON.stringify([
        { header: { type: "event", length: 0 }, payload: payload(firstId) },
      ]),
    });
    await seed({
      id: secondId,
      projectId: app.projectId,
      appId: secondApp.id,
      envelopeHeader: JSON.stringify({ event_id: secondId }),
      envelopeItems: JSON.stringify([
        { header: { type: "event", length: 0 }, payload: payload(secondId) },
      ]),
    });

    const firstFeed = await waitFor(
      () => listEvents(app.appId, "limit=100"),
      (rows) => rows.some((row) => row.id === firstId),
    );
    expect(firstFeed.some((row) => row.id === firstId)).toBe(true);
    expect(firstFeed.some((row) => row.id === secondId)).toBe(false);

    const secondFeed = await waitFor(
      () => listEvents(secondApp.id, "limit=100"),
      (rows) => rows.some((row) => row.id === secondId),
    );
    expect(secondFeed.some((row) => row.id === secondId)).toBe(true);
    expect(secondFeed.some((row) => row.id === firstId)).toBe(false);
  });
});

describe("DSN resolution", () => {
  it("picks the app by the public key alone, whatever the path segment", async () => {
    for (const segment of [app.projectId, crypto.randomUUID(), "1"]) {
      const eventId = crypto.randomUUID();
      const response = await fetch(
        `${TEST_ORIGIN}/api/${segment}/store/?sentry_key=${encodeURIComponent(app.publicKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event_id: eventId,
            level: "error",
            message: `path ${segment}`,
          }),
        },
      );
      expect(response.status).toBe(200);
      expect(await waitForStoredEvent(eventId)).toMatchObject({
        appId: app.appId,
        projectId: app.projectId,
      });
    }
  });
});

describe("Replay read fallbacks", () => {
  it("reports the replay as unavailable when object storage fails", async () => {
    const replayId = crypto.randomUUID();
    // The replay route builds its own S3Client per call from env, so point
    // it at an unreachable endpoint instead of patching the global client.
    const originalEndpoint = process.env.S3_ENDPOINT;
    process.env.S3_ENDPOINT = "http://127.0.0.1:1";
    try {
      const response = await fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/replays/${replayId}`,
        { headers: ADMIN_HEADERS },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        replayId,
        available: false,
        expiresAt: null,
        segments: [],
        nextCursor: null,
        hasMore: false,
      });
    } finally {
      if (originalEndpoint === undefined) delete process.env.S3_ENDPOINT;
      else process.env.S3_ENDPOINT = originalEndpoint;
    }
  });

  it("never serves another app's replay segments", async () => {
    // A segment stored under the second app's prefix, as ingest writes it.
    const replayId = crypto.randomUUID();
    const key = `${replayObjectPrefix(app.projectId, secondApp.id, replayId)}0-segment.json`;
    await objectStore().write(key, "[]");
    const read = async (appId: string) => {
      const response = await fetch(
        `${TEST_ORIGIN}/api/apps/${appId}/replays/${replayId}`,
        {
          headers: ADMIN_HEADERS,
        },
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { segments: { key: string }[] })
        .segments;
    };
    expect((await read(secondApp.id)).map((segment) => segment.key)).toEqual([
      key,
    ]);
    // Same replay id through an app the caller may read: nothing leaks.
    expect(await read(app.appId)).toEqual([]);
  });
});
