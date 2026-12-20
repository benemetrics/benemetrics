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
import { metricsDAO } from "clickhouse";
import { chQuery } from "clickhouse/client";
import { raw } from "clickhouse/params";
import { events, issueEvents } from "clickhouse/schema/events";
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

import { summarizeReleases } from "../domain/releases";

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
  return (await json<{ data: ReleaseResponse[] }>(
    await apiRequest("GET", `/api/apps/${appId}/releases`),
  )).data;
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

  it("lists distinct release environments and a project's hourly trend", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    for (const environment of ["staging", "production", "staging", undefined])
      await ingestStore(projectId, publicKey, { event_id: crypto.randomUUID(), release: "12.0.0", environment, message: "boom" });
    const release = await waitForRelease(appId, "12.0.0", 4);
    expect(release.environments).toEqual(["production", "staging"]);
    const stats = await json<Array<{ appId: string; trend: Array<{ bucketStart: string; count: number }> }>>(
      await apiRequest("GET", `/api/projects/${projectId}/releases?appIds=${appId}`),
    );
    expect(stats[0]?.appId).toBe(appId);
    expect(stats[0]?.trend.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(4);
    expect(Date.parse(stats[0]!.trend[0]!.bucketStart) % 3_600_000).toBe(0);
  });

  it("uses the hourly release projection without changing counts", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const eventId = crypto.randomUUID();
    for (let i = 0; i < 2; i++)
      await ingestStore(projectId, publicKey, { event_id: eventId, release: "projection", message: "projection" });
    const marker = crypto.randomUUID();
    await ingestStore(projectId, publicKey, { event_id: marker, release: "projection", message: "marker" });
    await waitForStoredEvent(marker);
    const query = `SELECT release, toString(toStartOfHour(receivedAt)) AS bucket, uniq(id) AS count
      FROM ${events.qualifiedName}
      WHERE projectId = {projectId:String} AND appId = {appId:String}
        AND toStartOfHour(receivedAt) >= toStartOfHour(now64(3)) - INTERVAL 23 HOUR
      GROUP BY release, bucket ORDER BY release, bucket`;
    const params = { projectId, appId };
    const projected = await chQuery(raw(`${query} SETTINGS force_optimize_projection_name='release_hour'`, params));
    const original = await chQuery(raw(`${query} SETTINGS optimize_use_projections=0`, params));
    expect(projected).toEqual(original);
    expect(projected.reduce<number>((sum, row) => sum + Number((row as { count: number }).count), 0)).toBe(2);
  });

  it("uses the release list projection without changing counts", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const eventId = crypto.randomUUID();
    for (let i = 0; i < 2; i++)
      await ingestStore(projectId, publicKey, { event_id: eventId, release: "projection", message: "projection" });
    const marker = crypto.randomUUID();
    await ingestStore(projectId, publicKey, { event_id: marker, release: "projection", message: "marker" });
    await waitForStoredEvent(marker);
    const query = `SELECT release, uniq(id) AS count, min(receivedAt) AS first_seen, max(receivedAt) AS last_seen
      FROM ${events.qualifiedName}
      WHERE projectId = {projectId:String} AND appId = {appId:String} AND release != ''
      GROUP BY release`;
    const params = { projectId, appId };
    const projected = await chQuery(raw(`${query} SETTINGS force_optimize_projection_name='release_list'`, params));
    const original = await chQuery(raw(`${query} SETTINGS optimize_use_projections=0`, params));
    expect(projected).toEqual(original);
    expect(projected.map((row) => Number((row as { count: number }).count))).toEqual([2]);
  });

  it("uses the first release projection without changing the first release", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const message = `first release ${uniq()}`;
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await ingestStore(projectId, publicKey, { event_id: first, release: "1.0.0", message });
    await waitForStoredEvent(first);
    await ingestStore(projectId, publicKey, { event_id: second, release: "2.0.0", message });
    await waitForStoredEvent(second);
    const query = `SELECT fingerprint, argMin(release, tuple(receivedAt, eventId)) AS first_release
      FROM ${issueEvents.qualifiedName}
      WHERE appId = {appId:String}
      GROUP BY fingerprint`;
    const params = { appId };
    const projected = await chQuery(raw(`${query} SETTINGS force_optimize_projection_name='first_release'`, params));
    const original = await chQuery(raw(`${query} SETTINGS optimize_use_projections=0`, params));
    expect(projected).toEqual(original);
    expect(projected.map((row) => (row as { first_release: string }).first_release)).toEqual(["1.0.0"]);
  });

  it("lists each event release in a multi-event envelope", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const body = [JSON.stringify({ event_id: first }), JSON.stringify({ type: "event", content_type: "application/json" }), JSON.stringify({ event_id: first, message: "first", release: "v1" }), JSON.stringify({ type: "event", content_type: "application/json" }), JSON.stringify({ event_id: second, message: "second", release: "v2" })].join("\n");
    expect((await fetch(`${baseUrl}/api/${projectId}/envelope/?sentry_key=${publicKey}`, { method: "POST", body })).status).toBe(200);
    await waitForStoredEvent(first);
    await waitForStoredEvent(second);
    const releases = await waitFor(() => listReleases(appId), (rows) => rows.some((row) => row.version === "v1") && rows.some((row) => row.version === "v2"));
    expect(releases.map((row) => row.version).sort()).toEqual(["v1", "v2"]);
  });

  it("pages every release without repeating versions", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    for (const version of ["page-1", "page-2", "page-3"]) {
      await ingestStore(projectId, publicKey, { event_id: crypto.randomUUID(), release: version, message: version });
      await Bun.sleep(20);
    }
    await waitFor(() => listReleases(appId), (releases) => releases.length === 3);
    const first = await json<{ data: ReleaseResponse[]; nextCursor: string | null }>(await apiRequest("GET", `/api/apps/${appId}/releases?limit=2`));
    expect(first.data.map((release) => release.version)).toEqual(["page-3", "page-2"]);
    expect(first.nextCursor).toBeTruthy();
    const second = await json<{ data: ReleaseResponse[]; nextCursor: string | null }>(await apiRequest("GET", `/api/apps/${appId}/releases?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`));
    expect(second.data.map((release) => release.version)).toEqual(["page-1"]);
    expect(second.nextCursor).toBeNull();
  });

  it("breaks timestamp ties by version and finishes on an exact page", async () => {
    const { projectId, appId } = await startTestApp();
    const receivedAt = new Date().toISOString();
    await metricsDAO.insert(["a", "b", "c", "d"].map((dimension) => ({
      projectId, appId, eventId: crypto.randomUUID(), metric: "session_total", value: 1, dimension, tags: {}, receivedAt,
    })));
    const first = await json<{ data: ReleaseResponse[]; nextCursor: string | null }>(await apiRequest("GET", `/api/apps/${appId}/releases?limit=2`));
    expect(first.data.map((release) => release.version)).toEqual(["d", "c"]);
    expect(await json(await apiRequest("GET", `/api/projects/${projectId}/releases?appIds=${appId}`))).toMatchObject([{ appId, release: "d" }]);
    const second = await json<{ data: ReleaseResponse[]; nextCursor: string | null }>(await apiRequest("GET", `/api/apps/${appId}/releases?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`));
    expect(second.data.map((release) => release.version)).toEqual(["b", "a"]);
    expect(second.nextCursor).toBeNull();
    expect((await apiRequest("GET", `/api/apps/${appId}/releases?cursor=invalid`)).status).toBe(400);
  });

  it("reaches releases beyond the old 100-version limit", async () => {
    const { projectId, appId } = await startTestApp();
    const receivedAt = new Date().toISOString();
    await metricsDAO.insert(Array.from({ length: 105 }, (_, i) => ({
      projectId, appId, eventId: crypto.randomUUID(), metric: "session_total", value: 1,
      dimension: `v${String(i).padStart(3, "0")}`, tags: {}, receivedAt,
    })));
    const first = await json<{ data: ReleaseResponse[]; nextCursor: string | null }>(await apiRequest("GET", `/api/apps/${appId}/releases?limit=100`));
    const second = await json<{ data: ReleaseResponse[]; nextCursor: string | null }>(await apiRequest("GET", `/api/apps/${appId}/releases?limit=100&cursor=${encodeURIComponent(first.nextCursor!)}`));
    expect(new Set([...first.data, ...second.data].map((release) => release.version)).size).toBe(105);
    expect(second.nextCursor).toBeNull();
    expect(await json(await apiRequest("GET", `/api/apps/${appId}/releases/totals`))).toEqual({ active: 105, dead: 0, eventCount: 0 });
  });

  it("counts all releases for the page totals", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const eventId = crypto.randomUUID();
    await ingestStore(projectId, publicKey, { event_id: eventId, release: "totals", message: "totals" });
    await waitForRelease(appId, "totals");
    expect(await json(await apiRequest("GET", `/api/apps/${appId}/releases/totals`))).toEqual({ active: 1, dead: 0, eventCount: 1 });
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
    // Both 6.1.0 events fall in the last 24 hours.
    expect(
      summary61.trend.reduce((sum, bucket) => sum + bucket.count, 0),
    ).toBe(2);

    expect(summary60.issueCount).toBe(2);
    expect(summary60.newIssueCount).toBe(2);
    expect(summary60.regressedIssueCount).toBe(0);

    // The regression is history: ignoring the issue does not erase it from
    // 6.1.0, and the issue showing up again in 6.2.0 is no new regression.
    const ignored = await apiRequest(
      "PATCH",
      `/api/apps/${appId}/issues/${paymentIssue.id}`,
      { status: "ignored" },
    );
    expect(ignored.status).toBe(200);
    const thirdPayment = crypto.randomUUID();
    await ingestStore(projectId, publicKey, {
      event_id: thirdPayment,
      release: "6.2.0",
      message: `Payment failed ${tag}`,
    });
    await waitForStoredEvent(thirdPayment);
    const after = await waitFor(
      () => listReleases(appId),
      (releases) =>
        releases.some(
          (entry) => entry.version === "6.2.0" && entry.issueCount === 1,
        ),
    );
    expect(after.find((entry) => entry.version === "6.1.0")).toMatchObject({
      regressedIssueCount: 1,
    });
    expect(after.find((entry) => entry.version === "6.2.0")).toMatchObject({
      newIssueCount: 0,
      regressedIssueCount: 0,
    });
  });

  it("reports crash-free sessions over active releases only", async () => {
    const { projectId, appId } = await startTestApp();
    const sample = (
      release: string,
      metric: string,
      value: number,
      daysAgo: number,
    ) => ({
      projectId,
      appId,
      eventId: crypto.randomUUID(),
      metric,
      value,
      dimension: release,
      tags: {},
      receivedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    });
    // 12.0.0 is active; 11.0.0 has been quiet for 4 days, so it is dead.
    await metricsDAO.insert([
      sample("12.0.0", "session_total", 4, 0),
      sample("12.0.0", "session_crashed", 1, 0),
      sample("11.0.0", "session_total", 10, 4),
      sample("11.0.0", "session_crashed", 5, 4),
    ]);

    expect(
      await json(await apiRequest("GET", `/api/apps/${appId}/crash-free`)),
    ).toEqual({ sessionCount: 4, crashedSessionCount: 1 });
    expect(await json(await apiRequest("GET", `/api/projects/${projectId}/releases?appIds=${appId}`)))
      .toMatchObject([{ appId, sessionCount: 4, crashedSessionCount: 1 }]);
  });

  it("counts repeated updates for one session once", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const sid = crypto.randomUUID();
    for (const [init, status] of [[true, "ok"], [false, "crashed"], [false, "crashed"]] as const)
      expect((await ingestSession(projectId, publicKey, { sid, init, status, attrs: { release: "repeat-crash" } })).status).toBe(200);
    expect((await ingestSession(projectId, publicKey, { sid: crypto.randomUUID(), init: true, status: "ok", attrs: { release: "marker" } })).status).toBe(200);
    await waitFor(() => listReleases(appId), (rows) => rows.some((row) => row.version === "marker"));
    const release = await waitFor(() => listReleases(appId), (rows) => rows.some((row) => row.version === "repeat-crash" && row.crashedSessionCount > 0));
    expect(release.find((row) => row.version === "repeat-crash")).toMatchObject({ sessionCount: 1, crashedSessionCount: 1 });
    expect(await json(await apiRequest("GET", `/api/apps/${appId}/crash-free`))).toEqual({ sessionCount: 2, crashedSessionCount: 1 });
    expect(await json(await apiRequest("GET", `/api/projects/${projectId}/releases?appIds=${appId}`))).toMatchObject([{ appId, sessionCount: 2, crashedSessionCount: 1 }]);
  });

  it("counts a shared session ID once per active release", async () => {
    const { projectId, appId } = await startTestApp();
    const eventId = crypto.randomUUID();
    const receivedAt = new Date().toISOString();
    await metricsDAO.insert([
      ...["v1", "v2"].map((dimension) => ({ projectId, appId, eventId, metric: "session_started_unique", value: 1, dimension, tags: {}, receivedAt })),
      { projectId, appId, eventId, metric: "session_crashed_unique", value: 1, dimension: "v2", tags: {}, receivedAt },
    ]);
    expect(await listReleases(appId)).toHaveLength(2);
    expect(await json(await apiRequest("GET", `/api/apps/${appId}/crash-free`))).toEqual({ sessionCount: 2, crashedSessionCount: 1 });
    expect(await json(await apiRequest("GET", `/api/projects/${projectId}/releases?appIds=${appId}`))).toMatchObject([{ appId, sessionCount: 2, crashedSessionCount: 1 }]);
  });

  it("includes a release with a crash but no retained session start", async () => {
    const { projectId, appId } = await startTestApp();
    await metricsDAO.insert([{
      projectId, appId, eventId: crypto.randomUUID(), metric: "session_crashed_unique",
      value: 1, dimension: "crash-only", tags: {}, receivedAt: new Date().toISOString(),
    }]);
    expect(await listReleases(appId)).toMatchObject([{ version: "crash-only", sessionCount: 0, crashedSessionCount: 1 }]);
    expect(await json(await apiRequest("GET", `/api/apps/${appId}/crash-free`))).toEqual({ sessionCount: 0, crashedSessionCount: 1 });
    expect(await json(await apiRequest("GET", `/api/projects/${projectId}/releases?appIds=${appId}`))).toMatchObject([{ appId, release: "crash-only", sessionCount: 0, crashedSessionCount: 1 }]);
    expect(await json(await apiRequest("GET", `/api/apps/${appId}/releases/totals`))).toMatchObject({ active: 1 });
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
    expect(
      await json(
        await apiRequest(
          "GET",
          `/api/projects/${projectId}/releases?appIds=${appId}`,
        ),
      ),
    ).toMatchObject([{ appId, release: "7.0.0" }]);
  });
});

describe("summarizeReleases", () => {
  const release = {
    version: "1.0.0",
    eventCount: 3,
    firstSeen: "2026-01-01T00:00:00.000Z",
    lastSeen: "2026-01-02T00:00:00.000Z",
    environments: [],
    userCount: 0,
    replayCount: 0,
    sessionCount: 0,
    crashedSessionCount: 0,
    trend: [],
  };

  it("counts only issues that still exist, fatal ones included", () => {
    const [summary] = summarizeReleases(
      [
        {
          ...release,
          issues: [
            { fingerprint: "kept", fatal: true, isNew: true },
            { fingerprint: "gone", fatal: true, isNew: true },
          ],
        },
      ],
      [
        {
          fingerprint: "kept",
          status: "unresolved",
          regressedReleases: [],
        },
      ],
    );
    expect(summary).toMatchObject({
      issueCount: 1,
      newIssueCount: 1,
      unresolvedIssueCount: 1,
      fatalCount: 1,
    });
    expect(summary).not.toHaveProperty("issues");
  });

  it("counts an issue that is both new and regressed only as regressed", () => {
    const [summary] = summarizeReleases(
      [
        {
          ...release,
          issues: [{ fingerprint: "issue", fatal: false, isNew: true }],
        },
      ],
      [
        {
          fingerprint: "issue",
          status: "unresolved",
          regressedReleases: ["1.0.0"],
        },
      ],
    );
    expect(summary).toMatchObject({ newIssueCount: 0, regressedIssueCount: 1 });
  });
});
