/**
 * Hop 5: live views. The issue tracker publishes each ingest batch, and
 * ingest each event, to the LIVE stream; `GET /api/apps/:appId/issues/live`
 * and `/events/live` stream the app's lines to the browser as JSON lines.
 * Their token and access checks are unit tested (backend/unit/apps.test.ts).
 */

import { describe, it, expect } from "bun:test";
import { applyIngestedEvent } from "../issues/tracking";
import { dispatchIngestedEvent } from "../domain/ingest";
import { live as liveStream, manager, TOPICS } from "../nats";
import type { IssueDigest } from "../domain/issue-digest";
import {
  ADMIN_HEADERS,
  handleFetch,
  startTestApp,
  TEST_ORIGIN,
} from "./test-helpers";

const digest = (title: string): IssueDigest => ({
  eventId: crypto.randomUUID(),
  fingerprint: crypto.randomUUID(),
  title,
  culprit: null,
  level: "error",
  type: "error",
  release: null,
  environment: null,
  user: null,
  replayId: null,
  tags: {},
});

const live = (path: string, since: string) =>
  handleFetch(
    `${TEST_ORIGIN}/api/apps/${path}/live?since=${encodeURIComponent(since)}`,
    { headers: ADMIN_HEADERS },
  );

/** The stream's first `count` lines, parsed; the stream is closed afterwards. */
async function lines(response: Response, count: number) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/x-ndjson");
  const reader = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  let text = "";
  while (text.split("\n").length <= count)
    text += (await reader.read()).value ?? "";
  await reader.cancel();
  return text
    .split("\n")
    .slice(0, count)
    .map((line) => JSON.parse(line));
}

describe("Hop 5: live views", () => {
  it("streams the app's issue batches, resuming from `since`", async () => {
    const app = await startTestApp();
    const other = await startTestApp();
    const since = new Date().toISOString();
    // Another app's batch first: it must not reach this app's stream.
    await applyIngestedEvent(
      other.appId,
      [digest("elsewhere")],
      since,
      other.projectId,
    );
    const opened = digest("live one");
    await applyIngestedEvent(app.appId, [opened], since, app.projectId);

    const [start, line] = await lines(
      await live(`${app.appId}/issues`, since),
      2,
    );
    // First the start time, to resume from.
    expect(start).toEqual({ receivedAt: since });
    expect(line.receivedAt).toBe(since);
    expect(line.digests).toEqual([opened]);
    expect(line.newIssues).toEqual([
      {
        id: expect.any(String),
        fingerprint: opened.fingerprint,
        title: "live one",
      },
    ]);
    expect(line.regressions).toEqual([]);
  });

  it("frees its consumer when the client leaves", async () => {
    const app = await startTestApp();
    const consumers = async () =>
      (await manager.streams.info("LIVE")).state.consumer_count;
    const before = await consumers();
    const controller = new AbortController();
    const stream = liveStream(
      `${TOPICS.LIVE}.events.${app.appId}`,
      new Date().toISOString(),
      controller.signal,
    );
    await stream.next();
    expect(await consumers()).toBe(before + 1);

    controller.abort();
    expect((await stream.next()).done).toBe(true);
    expect(await consumers()).toBeLessThanOrEqual(before);
  });

  it("streams the app's events as the event routes return them", async () => {
    const app = await startTestApp();
    const other = await startTestApp();
    const since = new Date().toISOString();
    const message = (appId: string, projectId: string) => ({
      id: crypto.randomUUID(),
      projectId,
      appId,
      envelopeHeader: "{}",
      envelopeItems: "[]",
      receivedAt: since,
      type: "store" as const,
    });
    const elsewhere = message(other.appId, other.projectId);
    await dispatchIngestedEvent(
      { projectId: other.projectId, id: other.appId },
      elsewhere,
    );
    const event = message(app.appId, app.projectId);
    await dispatchIngestedEvent(
      { projectId: app.projectId, id: app.appId },
      event,
    );

    const [start, line] = await lines(
      await live(`${app.appId}/events`, since),
      2,
    );
    expect(start).toEqual({ receivedAt: since });
    expect(line).toEqual({
      id: event.id,
      receivedAt: since,
      envelopeItems: event.envelopeItems,
    });
  });
});
