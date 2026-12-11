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
 *   - Unreachable releases after the owning app is deleted
 * Runs in-process through app.handle (no listener, no port).
 */

import { describe, it, expect } from "bun:test";
import { metricsDAO } from "clickhouse";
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
  it("auto-creates a release when an event with a new version is ingested", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const eventId = crypto.randomUUID();
    // No release row exists before the first event.
    expect(await listReleases(appId)).toHaveLength(0);

    const response = await ingestStore(projectId, publicKey, {
      event_id: eventId,
      release: "1.0.0",
      message: "boom",
    });
    expect(response.status).toBe(200);

    const release = await waitForRelease(appId, "1.0.0");
    expect(release.version).toBe("1.0.0");
    expect(release.eventCount).toBe(1);
    expect(release.firstSeen).toBeTypeOf("string");
    expect(release.lastSeen).toBe(release.firstSeen);
  });

  it("updates metrics as more events for the same version arrive", async () => {
    const { projectId, appId, publicKey } = await startTestApp();

    const first = crypto.randomUUID();
    await ingestStore(projectId, publicKey, {
      event_id: first,
      release: "2.0.0",
      message: "one",
    });
    const second = crypto.randomUUID();
    await ingestStore(projectId, publicKey, {
      event_id: second,
      release: "2.0.0",
      message: "two",
    });

    const release = await waitForRelease(appId, "2.0.0", 2);
    expect(release.eventCount).toBe(2);
    expect(release.firstSeen).toBeTypeOf("string");
    expect(release.lastSeen).toBeTypeOf("string");
    expect(String(release.firstSeen) <= String(release.lastSeen)).toBe(true);
  });

  it("creates a separate release row for each version", async () => {
    const { projectId, appId, publicKey } = await startTestApp();

    await ingestStore(projectId, publicKey, {
      event_id: crypto.randomUUID(),
      release: "3.0.0",
    });
    await ingestStore(projectId, publicKey, {
      event_id: crypto.randomUUID(),
      release: "3.1.0",
    });
    await ingestStore(projectId, publicKey, {
      event_id: crypto.randomUUID(),
      release: "3.0.0",
    });

    const v30 = await waitForRelease(appId, "3.0.0", 2);
    const v31 = await waitForRelease(appId, "3.1.0", 1);
    expect(v30.eventCount).toBe(2);
    expect(v31.eventCount).toBe(1);

    const listed = await listReleases(appId);
    expect(listed).toHaveLength(2);
  });

  it("tracks releases sent through the envelope endpoint", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const eventId = crypto.randomUUID();

    const response = await ingestEnvelope(projectId, publicKey, {
      event_id: eventId,
      release: "4.0.0",
      message: "via envelope",
    });
    expect(response.status).toBe(200);

    const release = await waitForRelease(appId, "4.0.0");
    expect(release.eventCount).toBe(1);
  });

  it("ignores events without a release field", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const eventId = crypto.randomUUID();

    const response = await ingestStore(projectId, publicKey, {
      event_id: eventId,
      message: "no release",
    });
    expect(response.status).toBe(200);
    await waitForStoredEvent(eventId);

    const listed = await listReleases(appId);
    expect(listed).toHaveLength(0);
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
    // The project overview agrees on the app's latest release.
    const stats = await json<{
      events: Array<{ appId: string; release: string }>;
    }>(await apiRequest("GET", `/api/projects/${projectId}/stats`));
    expect(stats.events.find((row) => row.appId === appId)?.release).toBe(
      "7.0.0",
    );
  });

  it("breaks a first-seen tie the same way on the project overview", async () => {
    const { projectId, appId } = await startTestApp();
    const receivedAt = new Date().toISOString();
    // Two releases first seen in the same millisecond, the lower one first.
    await metricsDAO.insert(
      ["11.0.0", "11.0.1"].map((release) => ({
        projectId,
        appId,
        eventId: crypto.randomUUID(),
        metric: "session_total",
        value: 1,
        dimension: release,
        tags: {},
        receivedAt,
      })),
    );

    const [latest] = await waitFor(
      () => listReleases(appId),
      (releases) => releases.length === 2,
    );
    expect(latest?.version).toBe("11.0.1");
    const stats = await json<{
      events: Array<{ appId: string; release: string }>;
    }>(await apiRequest("GET", `/api/projects/${projectId}/stats`));
    expect(stats.events.find((row) => row.appId === appId)?.release).toBe(
      "11.0.1",
    );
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
    const stats = await json<{
      events: Array<{ appId: string }>;
    }>(await apiRequest("GET", `/api/projects/${projectId}/stats`));
    expect(stats.events.find((row) => row.appId === appId)).toMatchObject({
      sessionCount: 4,
      crashedSessionCount: 1,
    });
  });

  it("reports each app's hourly event trend on the project overview", async () => {
    const { projectId, appId, publicKey } = await startTestApp();
    const eventId = crypto.randomUUID();
    await ingestStore(projectId, publicKey, {
      event_id: eventId,
      release: "13.0.0",
      message: "trend",
    });
    await waitForStoredEvent(eventId);

    const stats = await json<{
      events: Array<{
        appId: string;
        trend: Array<{ bucketStart: string; count: number }>;
      }>;
    }>(await apiRequest("GET", `/api/projects/${projectId}/stats`));
    const [bucket, ...rest] =
      stats.events.find((entry) => entry.appId === appId)?.trend ?? [];
    expect(rest).toEqual([]);
    expect(bucket?.count).toBe(1);
    // A whole hour within the last day.
    expect(Date.parse(bucket!.bucketStart) % 3_600_000).toBe(0);
    expect(Date.now() - Date.parse(bucket!.bucketStart)).toBeLessThan(
      86_400_000,
    );
  });

  it("stops listing releases once the owning app is deleted", async () => {
    const { projectId, appId, publicKey } = await startTestApp();

    await ingestStore(projectId, publicKey, {
      event_id: crypto.randomUUID(),
      release: "10.0.0",
      message: "doomed",
    });
    await waitForRelease(appId, "10.0.0");

    const response = await apiRequest("DELETE", `/api/apps/${appId}`);
    expect(response.status).toBe(200);

    // The app is out of scope after deletion, so its releases are gone too.
    const after = await apiRequest("GET", `/api/apps/${appId}/releases`);
    expect(after.status).toBe(404);
  });
});

describe("summarizeReleases", () => {
  const release = {
    version: "1.0.0",
    eventCount: 3,
    firstSeen: "2026-01-01T00:00:00.000Z",
    lastSeen: "2026-01-02T00:00:00.000Z",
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
