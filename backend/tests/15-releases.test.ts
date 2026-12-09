/**
 * API Test: Releases
 *
 * Releases are derived from ingested events: the first event carrying a
 * version makes it appear in the list. Event counters, issue breakdowns
 * and trends all come from ClickHouse; there is no release index in
 * Postgres.
 *
 * Covers:
 *   - Auto-listing on ingestion (store + envelope endpoints)
 *   - Metric updates on subsequent events for the same version
 *   - One release row per version per app
 *   - Listing only versions with events or sessions, newest first
 *   - Per-release issue summary (new / regressed issues)
 * The issue classification and the route are unit tested
 * (backend/unit/releases.test.ts).
 * Runs in-process through app.handle (no listener, no port).
 */

import { describe, it, expect } from "bun:test";
import {
  handleFetch as fetch,
  TEST_ORIGIN,
  waitForStoredEvent,
  startTestApp,
  makeApiRequest,
  issueUrl,
  uniq,
  json,
  waitFor,
} from "./test-helpers";
const apiRequest = makeApiRequest(() => TEST_ORIGIN);
const baseUrl = TEST_ORIGIN;

import type { summarizeReleases } from "../domain/releases";

// Mirrors the endpoint shape without retyping it.
type ReleaseResponse = ReturnType<typeof summarizeReleases>[number];

// Ingests an event through the store endpoint (JSON body, sentry_key auth).
async function ingestStore(
  projectId: string,
  publicKey: string,
  event: Record<string, unknown>,
): Promise<Response> {
  return await fetch(
    `${baseUrl}/api/${projectId}/store/?sentry_key=${encodeURIComponent(publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    },
  );
}

// Ingests a raw Sentry envelope through the envelope endpoint.
async function ingestEnvelope(
  projectId: string,
  publicKey: string,
  event: Record<string, unknown>,
): Promise<Response> {
  const raw = [
    JSON.stringify({
      event_id: event.event_id,
      sent_at: new Date().toISOString(),
    }),
    JSON.stringify({ type: "event", content_type: "application/json" }),
    JSON.stringify(event),
  ].join("\n");

  return await fetch(
    `${baseUrl}/api/${projectId}/envelope/?sentry_key=${encodeURIComponent(publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: raw,
    },
  );
}

// Sends one session update the way SDKs do: an envelope with a `session` item.
async function ingestSession(
  projectId: string,
  publicKey: string,
  session: Record<string, unknown>,
): Promise<Response> {
  const raw = [
    JSON.stringify({ sent_at: new Date().toISOString() }),
    JSON.stringify({ type: "session", content_type: "application/json" }),
    JSON.stringify(session),
  ].join("\n");
  return await fetch(
    `${baseUrl}/api/${projectId}/envelope/?sentry_key=${encodeURIComponent(publicKey)}`,
    { method: "POST", body: raw },
  );
}

async function listReleases(appId: string): Promise<ReleaseResponse[]> {
  return await json<ReleaseResponse[]>(
    await apiRequest("GET", `/api/apps/${appId}/releases`),
  );
}

// Issue tracking runs after ingestion, so the test polls until the issue
// exists before resolving it.
async function findIssue(appId: string, fingerprint: string) {
  const body = await waitFor(
    async () =>
      json<{ data: Array<{ id: string; fingerprint: string }> }>(
        await apiRequest("GET", issueUrl(appId, {}, { limit: "200" })),
      ),
    (page) => page.data.some((entry) => entry.fingerprint === fingerprint),
  );
  return body.data.find((entry) => entry.fingerprint === fingerprint)!;
}

// Ingestion is asynchronous, so the list is polled until the version has
// at least `eventCount` events.
async function waitForRelease(
  appId: string,
  version: string,
  eventCount = 1,
): Promise<ReleaseResponse> {
  const listed = await waitFor(
    () => listReleases(appId),
    (releases) =>
      releases.some((r) => r.version === version && r.eventCount >= eventCount),
  );
  const release = listed.find((r) => r.version === version);
  expect(release?.eventCount).toBeGreaterThanOrEqual(eventCount);
  return release!;
}

describe("Releases (auto-created from ingestion)", () => {
  it("lists one release per version from the store and envelope endpoints, counting its events", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    // No release row exists before the first event.
    expect(await listReleases(appId)).toHaveLength(0);

    for (const release of ["1.0.0", "1.0.0", undefined])
      expect(
        (
          await ingestStore(projectId, publicKey, {
            event_id: crypto.randomUUID(),
            release,
            message: "boom",
          })
        ).status,
      ).toBe(200);
    const viaEnvelope = crypto.randomUUID();
    expect(
      (
        await ingestEnvelope(projectId, publicKey, {
          event_id: viaEnvelope,
          release: "1.1.0",
          message: "via envelope",
        })
      ).status,
    ).toBe(200);
    await waitForStoredEvent(viaEnvelope);

    const first = await waitForRelease(appId, "1.0.0", 2);
    expect(first.eventCount).toBe(2);
    expect(first.firstSeen <= first.lastSeen).toBe(true);
    expect((await waitForRelease(appId, "1.1.0")).eventCount).toBe(1);
    // The event without a release lists none.
    expect(await listReleases(appId)).toHaveLength(2);
  });

  it("orders the list by first event, newest first", async () => {
    const { projectId, appId, publicKey } = await startTestApp();

    // Sequential ingestion gives distinct receivedAt values, newest last. The
    // trailing 10.0.0 event makes it the most recently seen, not the newest.
    for (const version of ["10.0.0", "10.1.0", "10.2.0", "10.0.0"]) {
      await ingestStore(projectId, publicKey, {
        event_id: crypto.randomUUID(),
        release: version,
      });
      await Bun.sleep(20);
    }
    await waitForRelease(appId, "10.0.0", 2);

    const listed = await waitFor(
      () => listReleases(appId),
      (releases) => releases.length === 3,
    );
    expect(listed.map((release) => release.version)).toEqual([
      "10.2.0",
      "10.1.0",
      "10.0.0",
    ]);
  });

  it("summarizes new and regressed issues per release", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const tag = uniq();

    const firstPayment = crypto.randomUUID();
    const nullPointer = crypto.randomUUID();
    const secondPayment = crypto.randomUUID();
    const timeout = crypto.randomUUID();

    await ingestStore(projectId, publicKey, {
      event_id: firstPayment,
      release: "6.0.0",
      message: `Payment failed ${tag}`,
      user: { id: "user-1" },
      contexts: { replay: { replay_id: "replay-a" } },
    });
    await ingestStore(projectId, publicKey, {
      event_id: nullPointer,
      release: "6.0.0",
      message: `Null pointer ${tag}`,
      user: { id: "user-2" },
    });
    await waitForStoredEvent(firstPayment);
    await waitForStoredEvent(nullPointer);

    // Resolve the payment issue before 6.1: its next occurrence is then a
    // regression, not merely an existing issue.
    const paymentIssue = await findIssue(appId, `msg:Payment failed ${tag}`);
    const resolved = await apiRequest(
      "PATCH",
      `/api/apps/${appId}/issues/${paymentIssue.id}`,
      { status: "resolved" },
    );
    expect(resolved.status).toBe(200);

    await ingestStore(projectId, publicKey, {
      event_id: secondPayment,
      release: "6.1.0",
      message: `Payment failed ${tag}`,
      user: { id: "user-1" },
      contexts: { replay: { replay_id: "replay-a" } },
    });
    await ingestStore(projectId, publicKey, {
      event_id: timeout,
      release: "6.1.0",
      message: `Timeout ${tag}`,
      level: "fatal",
    });
    await waitForStoredEvent(secondPayment);
    await waitForStoredEvent(timeout);

    await waitForRelease(appId, "6.0.0", 2);
    await waitForRelease(appId, "6.1.0", 2);

    const listed = await waitFor(
      () => listReleases(appId),
      (releases) =>
        releases.filter((entry) => entry.issueCount === 2).length === 2,
    );
    const summary61 = listed.find((entry) => entry.version === "6.1.0")!;
    const summary60 = listed.find((entry) => entry.version === "6.0.0")!;
    expect(summary61.issueCount).toBe(2);
    expect(summary61.newIssueCount).toBe(1);
    expect(summary61.regressedIssueCount).toBe(1);
    expect(summary61.unresolvedIssueCount).toBe(2);
    expect(summary61.userCount).toBe(1);
    expect(summary61.fatalCount).toBe(1);
    expect(summary61.replayCount).toBe(1);
    expect(summary61.trend.length).toBeGreaterThan(0);

    expect(summary60.issueCount).toBe(2);
    expect(summary60.newIssueCount).toBe(2);
    expect(summary60.regressedIssueCount).toBe(0);
  });

  it("lists a sessions-only release with its crash-free counts", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    for (const status of ["ok", "crashed", "abnormal", "exited"]) {
      const response = await ingestSession(projectId, publicKey, {
        sid: crypto.randomUUID(),
        init: true,
        status,
        attrs: { release: "7.0.0" },
      });
      expect(response.status).toBe(200);
    }

    const listed = await waitFor(
      () => listReleases(appId),
      (releases) => releases.some((release) => release.sessionCount === 4),
    );
    expect(listed).toHaveLength(1);
    // Only the crashed session counts as a crash: abnormal and exited don't.
    expect(listed[0]).toMatchObject({
      version: "7.0.0",
      sessionCount: 4,
      crashedSessionCount: 1,
      // Listed from its sessions alone: it sent no events.
      eventCount: 0,
    });
    // The project's apps page agrees on the app's latest release.
    const page = await json<{
      releases: Array<{ appId: string; release: string }>;
    }>(await apiRequest("GET", `/api/projects/${projectId}/overview/apps`));
    expect(page.releases.find((row) => row.appId === appId)?.release).toBe(
      "7.0.0",
    );
  });
});
