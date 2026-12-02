/**
 * E2E Test: Session replay for an issue.
 *
 * The error event links the recording that was running around it
 * (`contexts.replay.replay_id`); the backend returns pages of presigned
 * object-store URLs for that session's segments, which the browser streams
 * straight into rrweb.
 *
 * The suite runs against the compose RustFS (`docker compose up -d rustfs
 * rustfs-init`, bucket `benemetrics-replays`). The API is asserted for the
 * link, ordering, pagination, empty replays and app isolation.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  ADMIN_HEADERS,
  waitForEventListItem,
  type TestServer,
} from "./test-helpers";
import {
  mainPayload,
  type StoredEventRecord,
} from "frontend/src/lib/event-view";
// The later segment's message id sorts before the earlier one; only the
// start-time prefix in the object key keeps playback order correct.
const REPLAY_ID = "e2e-replay-0000-4000-8000-000000000001";
const EARLY_SEGMENT_ID = "ffffffff-1111-4111-8111-111111111111";
const LATE_SEGMENT_ID = "00000000-2222-4222-8222-222222222222";
const EARLY_START_MS = 1_700_000_000_000;
const LATE_START_MS = 1_700_000_030_000;

interface ReplaySegment {
  key: string;
  url: string;
  bytes: number;
}

interface ReplayPage {
  replayId: string;
  available: boolean;
  expiresAt: string | null;
  segments: ReplaySegment[];
  nextCursor: string | null;
  hasMore: boolean;
}

let testServer: TestServer;
let errorEventId = "";
let plainEventId = "";

function buildEnvelope(
  header: Record<string, unknown>,
  items: Array<{ header: Record<string, unknown>; payload: unknown }>,
): string {
  const lines = [JSON.stringify(header)];
  for (const item of items) {
    const payloadText = JSON.stringify(item.payload);
    lines.push(
      JSON.stringify({
        ...item.header,
        length: Buffer.byteLength(payloadText, "utf8"),
      }),
    );
    lines.push(payloadText);
  }
  return lines.join("\n");
}

// The DSN carries the public key as the userinfo (which resolveAuthorizedApp
// reads) and a fixed `/1` path the Sentry SDKs require.
async function sendEnvelope(envelope: string): Promise<Response> {
  const dsn = new URL(testServer.dsn);
  return await fetch(`${testServer.baseUrl}/api${dsn.pathname}/envelope/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_key=${encodeURIComponent(dsn.username)}, sentry_version=7`,
    },
    body: envelope,
  });
}

async function apiGet<T>(path: string): Promise<T> {
  const response = await fetch(`${testServer.baseUrl}${path}`, {
    headers: ADMIN_HEADERS,
  });
  return (await response.json()) as T;
}

function replayRequest(
  replayId: string,
  query = "",
  appId = testServer.appId,
): Promise<Response> {
  return fetch(
    `${testServer.baseUrl}/api/apps/${appId}/replays/${replayId}${query}`,
    { headers: ADMIN_HEADERS },
  );
}

// Ingest uploads the segments before it responds, so one read suffices.
async function readReplay(
  replayId: string,
  query = "",
  appId = testServer.appId,
): Promise<ReplayPage> {
  const response = await replayRequest(replayId, query, appId);
  expect(response.status).toBe(200);
  return (await response.json()) as ReplayPage;
}

function replayMeta(replayId: string, segmentId: number, timestamp: number) {
  return {
    type: "replay_event",
    replay_id: replayId,
    segment_id: segmentId,
    replay_type: "session",
    urls: ["https://example.com/checkout"],
    error_ids: [],
    trace_ids: [],
    timestamp,
  };
}

// A realistic rrweb batch: session meta, a full snapshot and incrementals,
// each carrying the millisecond timestamp the object key is ordered by.
function replayRecording(
  href: string,
  timestamp: number,
  label: string,
): Array<Record<string, unknown>> {
  return [
    { type: 4, data: { href, width: 1280, height: 720 }, timestamp, delay: 0 },
    {
      type: 2,
      data: {
        node: {
          type: 0,
          id: 1,
          childNodes: [
            {
              type: 2,
              id: 2,
              tagName: "html",
              attributes: {},
              childNodes: [
                {
                  type: 2,
                  id: 3,
                  tagName: "body",
                  attributes: {},
                  childNodes: [
                    { type: 3, id: 4, textContent: label, isStyle: false },
                  ],
                },
              ],
            },
          ],
        },
        initialOffset: { top: 0, left: 0 },
      },
      timestamp: timestamp + 1,
      delay: 1,
    },
    {
      type: 3,
      data: { source: 0, texts: label },
      timestamp: timestamp + 2,
      delay: 2,
    },
  ];
}

function eventPayload(
  eventId: string,
  message: string,
  contexts?: Record<string, unknown>,
) {
  return {
    event_id: eventId,
    level: "error",
    message,
    platform: "javascript",
    timestamp: 1700000000.5,
    ...(contexts ? { contexts } : {}),
    exception: {
      values: [{ type: "TypeError", value: "Cannot read 'id' of null" }],
    },
  };
}

async function sendEvent(
  eventId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const response = await sendEnvelope(
    buildEnvelope({ event_id: eventId, sent_at: new Date().toISOString() }, [
      { header: { type: "event", content_type: "application/json" }, payload },
    ]),
  );
  expect(response.status).toBe(200);
}

async function sendRecording(
  messageId: string,
  replayId: string,
  segmentId: number,
  recording: Array<Record<string, unknown>>,
  timestampSeconds: number,
): Promise<void> {
  const response = await sendEnvelope(
    buildEnvelope({ event_id: messageId, sent_at: new Date().toISOString() }, [
      {
        header: { type: "replay_event", content_type: "application/json" },
        payload: replayMeta(replayId, segmentId, timestampSeconds),
      },
      {
        header: { type: "replay_recording", content_type: "application/json" },
        payload: recording,
      },
    ]),
  );
  expect(response.status).toBe(200);
}

describe("Session replay on the issue details page", () => {
  beforeAll(async () => {
    testServer = await startTestServer();

    // The error event carries the replay link the SDK attaches while a
    // session is being recorded.
    errorEventId = crypto.randomUUID();
    await sendEvent(
      errorEventId,
      eventPayload(errorEventId, `Checkout crashed ${errorEventId}`, {
        replay: { replay_id: REPLAY_ID, segment_id: 1 },
      }),
    );

    await sendRecording(
      EARLY_SEGMENT_ID,
      REPLAY_ID,
      0,
      replayRecording(
        "https://example.com/checkout",
        EARLY_START_MS,
        "checkout",
      ),
      EARLY_START_MS / 1000,
    );
    await sendRecording(
      LATE_SEGMENT_ID,
      REPLAY_ID,
      1,
      replayRecording(
        "https://example.com/thank-you",
        LATE_START_MS,
        "thank-you",
      ),
      LATE_START_MS / 1000,
    );

    // An occurrence without any replay link, for the empty state.
    plainEventId = crypto.randomUUID();
    await sendEvent(
      plainEventId,
      eventPayload(plainEventId, `Plain error ${plainEventId}`),
    );
    for (const id of [errorEventId, plainEventId]) {
      await waitForEventListItem(
        testServer.baseUrl,
        (item) => item.id === id,
        20000,
        testServer.appId,
      );
    }
  }, 60000);

  afterAll(() => {
    testServer?.stop();
  });

  it("links the error event to its replay", async () => {
    const payload = async (eventId: string) =>
      mainPayload(
        (
          await apiGet<StoredEventRecord>(
            `/api/apps/${testServer.appId}/events/${eventId}`,
          )
        ).envelopeItems,
      ) as { contexts?: { replay?: { replay_id?: string } } };
    expect((await payload(errorEventId)).contexts?.replay?.replay_id).toBe(
      REPLAY_ID,
    );
    expect((await payload(plainEventId)).contexts?.replay).toBeUndefined();
  }, 60000);

  it("returns presigned segment URLs in playback order", async () => {
    const replay = await readReplay(REPLAY_ID);

    expect(replay.replayId).toBe(REPLAY_ID);
    expect(replay.available).toBe(true);
    expect(replay.hasMore).toBe(false);
    expect(replay.nextCursor).toBeNull();
    expect(replay.expiresAt).toBeTruthy();
    expect(replay.segments).toHaveLength(2);
    expect(replay.segments[0]!.bytes).toBeGreaterThan(0);

    // Playback order follows the start-time prefix, not the message id.
    expect(replay.segments[0]!.key).toContain(EARLY_SEGMENT_ID);
    expect(replay.segments[1]!.key).toContain(LATE_SEGMENT_ID);

    const early = (await (
      await fetch(replay.segments[0]!.url)
    ).json()) as Array<{
      timestamp: number;
      data?: { href?: string };
    }>;
    const late = (await (
      await fetch(replay.segments[1]!.url)
    ).json()) as Array<{
      data?: { texts?: string };
    }>;
    expect(early[0]!.timestamp).toBe(EARLY_START_MS);
    expect(early[0]!.data?.href).toBe("https://example.com/checkout");
    expect(late[2]!.data?.texts).toBe("thank-you");
  }, 60000);

  it("pages segments with the cursor (limit=1)", async () => {
    const first = await readReplay(REPLAY_ID, "?limit=1");
    expect(first.segments).toHaveLength(1);
    expect(first.segments[0]!.key).toContain(EARLY_SEGMENT_ID);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBe(first.segments[0]!.key);

    const secondResponse = await replayRequest(
      REPLAY_ID,
      `?limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`,
    );
    expect(secondResponse.status).toBe(200);
    const second = (await secondResponse.json()) as ReplayPage;
    expect(second.segments).toHaveLength(1);
    expect(second.segments[0]!.key).toContain(LATE_SEGMENT_ID);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();

    const invalid = await replayRequest(REPLAY_ID, "?cursor=replays/other");
    expect(invalid.status).toBe(400);
  }, 60000);

  it("returns an empty page for a replay with no stored segments", async () => {
    const replay = await readReplay("empty-replay-0000");
    expect(replay.replayId).toBe("empty-replay-0000");
    expect(replay.available).toBe(true);
    expect(replay.segments).toEqual([]);
    expect(replay.hasMore).toBe(false);
  }, 60000);

  it("never serves another app's segments for the same replay id", async () => {
    const other = await fetch(
      `${testServer.baseUrl}/api/projects/${testServer.projectId}/apps`,
      {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          name: "Other replay app",
          platform: "frontend",
        }),
      },
    );
    const { id } = (await other.json()) as { id: string };
    expect((await readReplay(REPLAY_ID, "", id)).segments).toEqual([]);
  }, 60000);

  it("rejects unauthenticated replay reads", async () => {
    const response = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/replays/${crypto.randomUUID()}`,
    );
    expect(response.status).toBe(401);
  });
});
