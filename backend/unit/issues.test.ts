/**
 * Issues: the tracking of an ingested batch (new issues, regressions and
 * their alerts), the issue routes, and the list that merges ClickHouse's
 * event projection with the issue state in Postgres.
 */
import type { IssueStatus } from "shared/issues";
import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { db } from "db";
import { issueDAO } from "db/dao/issues";
import { issueSuggestionDAO } from "db/dao/ai/suggestions";
import * as nats from "../nats";
import * as cache from "../cache";
import { keys } from "../cache";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { scopeDAO } from "db/dao/permissions/scope";
import { issueEventsDAO, type IssueListRow } from "clickhouse";
import { natsStream, TOPICS } from "../nats";
import { applyIngestedEvent } from "../issues/tracking";
import { findIssue, listIssues } from "../domain/issues";
import type { IssueDigest } from "../domain/issue-digest";
import { call, signIn } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const projectId = "0190f5a0-0000-7000-8000-000000000001";
const issueId = "0190f5a0-0000-7000-8000-0000000000e1";
const ruleId = "0190f5a0-0000-7000-8000-0000000000r1";
const channelId = "0190f5a0-0000-7000-8000-0000000000c1";
const receivedAt = "2026-12-09T10:00:00.000Z";
const identity = { id: channelId, name: "ops", type: "webhook" as const };

const digest = (
  fingerprint: string,
  extra: Partial<IssueDigest> = {},
): IssueDigest => ({
  eventId: crypto.randomUUID(),
  fingerprint,
  title: fingerprint,
  culprit: null,
  level: "error",
  type: "message",
  release: null,
  environment: null,
  user: null,
  replayId: null,
  tags: {},
  ...extra,
});

describe("applyIngestedEvent", () => {
  type Channel = { id: string; name: string; type: "webhook" };
  function track(rules: { id: string; name: string; channels: Channel[] }[]) {
    const tx = { tx: true };
    spyOn(db, "transaction").mockImplementation((async (
      run: (conn: unknown) => unknown,
    ) => run(tx)) as never);
    const publish = spyOn(natsStream, "publish").mockResolvedValue(
      undefined as never,
    );
    const listEnabled = spyOn(alertRuleDAO, "listEnabled").mockResolvedValue(
      rules as never,
    );
    spyOn(alertChannelDAO, "listIdentities").mockResolvedValue([
      identity,
      { ...identity, id: "other", name: "other" },
    ]);
    const recordTriggered = spyOn(
      alertRuleDAO,
      "recordTriggered",
    ).mockResolvedValue(undefined as never);
    const notified = () =>
      publish.mock.calls
        .filter(([subject]) => subject === TOPICS.NOTIFY)
        .map(([, body, options]) => ({
          ...(JSON.parse(body as string) as {
            channel: { id: string };
            notification: { trigger: string; issue: { title: string } };
          }),
          msgID: (options as { msgID: string }).msgID,
        }));
    const live = () =>
      publish.mock.calls
        .filter(([subject]) => subject === `${TOPICS.LIVE}.issues.${appId}`)
        .map(([, line]) => JSON.parse(line as string));
    return { tx, listEnabled, recordTriggered, notified, live };
  }
  const rule = { id: ruleId, name: "Issues", channels: [identity] };

  it("upserts the fingerprints in a fixed order so concurrent batches take row locks in the same order", async () => {
    track([]);
    const insert = spyOn(issueDAO, "insert").mockResolvedValue([]);

    await applyIngestedEvent(appId, [digest("c"), digest("a"), digest("b")], receivedAt, projectId);

    expect(insert.mock.calls[0]![1].map(({ fingerprint }) => fingerprint)).toEqual(["a", "b", "c"]);
  });

  it("opens one issue per new fingerprint and fires the new-issue rules once each", async () => {
    const {
      tx, listEnabled, recordTriggered, notified,
      live,
    } = track([rule]);
    const insert = spyOn(issueDAO, "insert").mockImplementation(async (_appId, rows) =>
      rows.map(({ fingerprint }) => ({ id: `id-${fingerprint}`, fingerprint, created: true, regressed: false })),
    );

    await applyIngestedEvent(
      appId,
      [
        digest("a", { release: "1.0", title: "first" }),
        digest("a", { release: "2.0", title: "latest" }),
        digest("b"),
      ],
      receivedAt,
      projectId,
    );

    // The first event's release; the latest event's title.
    expect(insert.mock.calls).toEqual([
      [
        appId,
        [
          { fingerprint: "a", release: "1.0", receivedAt },
          { fingerprint: "b", release: null, receivedAt },
        ],
        tx,
      ],
    ] as never);
    expect(listEnabled.mock.calls).toEqual([[appId, "new_issue", undefined, tx]] as never);
    expect(
      notified().map(({ channel, notification, msgID }) => [
        channel.id,
        notification.trigger,
        notification.issue.title,
        msgID,
      ]),
    ).toEqual([
      [
        channelId,
        "new_issue",
        "latest",
        `${ruleId}:id-a:${receivedAt}:${channelId}`,
      ],
      [
        channelId,
        "new_issue",
        "b",
        `${ruleId}:id-b:${receivedAt}:${channelId}`,
      ],
    ]);
    expect(recordTriggered).toHaveBeenCalledTimes(1);
    expect(live()).toMatchObject([
      {
        receivedAt,
        newIssues: [
          { id: "id-a", fingerprint: "a", title: "latest" },
          { id: "id-b", fingerprint: "b", title: "b" },
        ],
        regressions: [],
      },
    ]);
  });

  it("fires the regression rules only for an issue this batch reopened, and nothing for a repeat, an app deleted meanwhile or an empty batch", async () => {
    {
      const { listEnabled, notified } = track([rule]);
      spyOn(issueDAO, "insert").mockImplementation(async (_appId, rows) =>
        rows.map(({ fingerprint }) => ({
          id: `id-${fingerprint}`,
          fingerprint,
          created: false,
          regressed: fingerprint === "a",
        })),
      );


      await applyIngestedEvent(
        appId,
        [digest("a"), digest("b")],
        receivedAt,
        projectId,
      );

      expect(listEnabled.mock.calls.map(([, trigger]) => trigger)).toEqual([
        "regression",
      ]);
      expect(
        notified().map(({ notification }) => [
          notification.trigger,
          notification.issue.title,
        ]),
      ).toEqual([["regression", "a"]]);
    }
    {
      mock.clearAllMocks();
      const { listEnabled, notified, live } = track([rule]);
      spyOn(issueDAO, "insert").mockImplementation(async (_appId, rows) =>
        rows
          .filter(({ fingerprint }) => fingerprint !== "gone")
          .map(({ fingerprint }) => ({ id: "id", fingerprint, created: false, regressed: false })),
      );

      await applyIngestedEvent(
        appId,
        [digest("repeat"), digest("gone")],
        receivedAt,
        projectId,
      );
      await applyIngestedEvent(appId, [], receivedAt, projectId);

      expect(listEnabled).not.toHaveBeenCalled();
      expect(notified()).toEqual([]);
      expect(live()).toMatchObject([{ newIssues: [], regressions: [] }]);
    }
  });

  it("sends a rule to its own channels, an all-channels rule to every project channel, skips it when the project has none, and drops a failed live publish", async () => {
    {
      const { recordTriggered, notified } = track([
        rule,
        { id: "all", name: "All", channels: [] },
      ]);
      spyOn(issueDAO, "insert").mockResolvedValue([{ id: "id", fingerprint: "a", created: true, regressed: false }]);

      await applyIngestedEvent(appId, [digest("a")], receivedAt, projectId);

      expect(notified().map(({ channel }) => channel.id)).toEqual([
        channelId,
        channelId,
        "other",
      ]);
      expect(recordTriggered.mock.calls.map(([id]) => id)).toEqual([
        ruleId,
        "all",
      ]);
    }
    {
      mock.clearAllMocks();
      const { recordTriggered, notified } = track([
        { id: "all", name: "All", channels: [] },
      ]);
      spyOn(alertChannelDAO, "listIdentities").mockResolvedValue([]);
      spyOn(console, "error").mockImplementation(() => {});
      spyOn(issueDAO, "insert").mockResolvedValue([{ id: "id", fingerprint: "a", created: true, regressed: false }]);

      await applyIngestedEvent(appId, [digest("a")], receivedAt, projectId);

      expect(notified()).toEqual([]);
      expect(recordTriggered).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      track([]);
      spyOn(issueDAO, "insert").mockResolvedValue([{ id: "id", fingerprint: "a", created: true, regressed: false }]);
      spyOn(natsStream, "publish").mockRejectedValue(new Error("down"));

      await applyIngestedEvent(appId, [digest("a")], receivedAt, projectId);
    }
  });
});

const issue = (fingerprint: string, status: IssueStatus = "unresolved") => ({
  id: `id-${fingerprint}`,
  appId,
  fingerprint,
  status,
  resolvedAt: null,
  firstRelease: "1.0",
  lastSeen: receivedAt,
  createdAt: receivedAt,
});
const row = (fingerprint: string, eventCount = 1): IssueListRow => ({
  fingerprint,
  event_count: String(eventCount),
  user_count: "1",
  first_seen: receivedAt,
  first_release: "1.0",
  last_seen: receivedAt,
  latest_title: `title ${fingerprint}`,
  latest_culprit: "app.js:12",
  latest_level: "warning",
  latest_type: "error",
  last_release: "2.0",
  latest_tags: { region: "eu" },
  latest_event_id: `event-${fingerprint}`,
});
const decode = (cursor: string | undefined) =>
  JSON.parse(Buffer.from(cursor!, "base64").toString("utf8"));
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64");

describe("listIssues", () => {
  function scan(batches: IssueListRow[][], issues = batches.flat()) {
    const list = spyOn(issueEventsDAO, "list");
    for (const batch of batches) list.mockResolvedValueOnce(batch);
    list.mockResolvedValue([]);
    spyOn(issueDAO, "findByIdentity").mockImplementation(((
      _app: string,
      fingerprints: string[],
    ) =>
      Promise.resolve(
        issues
          .map(({ fingerprint }) => issue(fingerprint))
          .filter(({ fingerprint }) => fingerprints.includes(fingerprint)),
      )) as never);
    return list;
  }

  it("merges each event row with its issue, skipping rows whose issue is gone", async () => {
    scan([[row("a", 5), row("gone")]], [row("a")]);

    expect(await listIssues(appId, {})).toEqual({
      data: [
        {
          id: "id-a",
          appId,
          fingerprint: "a",
          title: "title a",
          culprit: "app.js:12",
          level: "warning",
          type: "error",
          firstRelease: "1.0",
          lastRelease: "2.0",
          tags: JSON.stringify({ region: "eu" }),
          status: "unresolved",
          resolvedAt: null,
          eventCount: 5,
          userCount: 1,
          firstSeen: receivedAt,
          lastSeen: receivedAt,
          latestEventId: "event-a",
        },
      ],
      meta: { sort: "new", nextCursor: undefined },
    });
  });

  it("serves at least one issue for a limit below 1, and pages from the decoded cursor encoding the sort's value", async () => {
    {
      for (const limit of [0, -5]) {
        scan([[row("a"), row("b")]]);
        expect((await listIssues(appId, { limit })).data).toHaveLength(1);
      }
    }
    {
      mock.clearAllMocks();
      const list = scan([[row("a", 7), row("b", 3)]]);

      const page = await listIssues(appId, {
        sort: "frequent",
        limit: 1,
        cursor: encode({ value: "9", fingerprint: "z" }),
      });

      expect(list.mock.calls[0]![0]).toMatchObject({
        sort: "frequent",
        cursor: { value: "9", fingerprint: "z" },
        limit: 100,
      });
      expect(decode(page.meta.nextCursor)).toEqual({
        value: "7",
        fingerprint: "a",
      });
    }
  });

  it("pre-filters a status to its fingerprints, scans every issue and filters each row at 200 matches, and scans at most five full batches for a short page", async () => {
    {
      const list = scan([[row("a")]]);
      const matching = spyOn(
        issueDAO,
        "findFingerprintsByStatus",
      ).mockResolvedValue(["a"]);

      await listIssues(appId, {
        statuses: ["unresolved"],
        excludedStatuses: ["ignored"],
      });
      expect(matching).toHaveBeenCalledWith(appId, {
        included: ["unresolved"],
        excluded: ["ignored"],
      });
      expect(list.mock.calls[0]![0]).toMatchObject({ fingerprints: ["a"] });

      list.mockClear();
      matching.mockResolvedValue([]);
      expect(await listIssues(appId, { statuses: ["ignored"] })).toEqual({
        data: [],
        meta: { sort: "new" },
      });
      expect(list).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      const list = scan([[row("a"), row("b")]]);
      spyOn(issueDAO, "findFingerprintsByStatus").mockResolvedValue(
        Array.from({ length: 200 }, (_, i) => `f${i}`),
      );
      spyOn(issueDAO, "findByIdentity").mockResolvedValue([
        issue("a", "resolved"),
        issue("b"),
      ]);

      const page = await listIssues(appId, { statuses: ["unresolved"] });

      expect(list.mock.calls[0]![0]).toMatchObject({ fingerprints: undefined });
      expect(page.data.map(({ fingerprint }) => fingerprint)).toEqual(["b"]);
    }
    {
      mock.clearAllMocks();
      const full = (batch: number) =>
        Array.from({ length: 100 }, (_, i) => row(`${batch}-${i}`));
      const list = scan([1, 2, 3, 4, 5, 6].map(full), []);

      const page = await listIssues(appId, {});

      expect(list).toHaveBeenCalledTimes(5);
      expect(page.data).toEqual([]);
      expect(decode(page.meta.nextCursor).fingerprint).toBe("5-99");
      // The second batch starts after the first one's last row.
      expect(list.mock.calls[1]![0]).toMatchObject({
        cursor: { fingerprint: "1-99" },
      });
    }
  });
});

describe("findIssue", () => {
  it("is undefined for an unknown issue, and falls back to the issue alone without events", async () => {
    const findById = spyOn(issueDAO, "findById").mockResolvedValue(undefined);
    const list = spyOn(issueEventsDAO, "list").mockResolvedValue([]);
    expect(await findIssue(appId, issueId)).toBeUndefined();

    findById.mockResolvedValue(issue("a"));
    expect(await findIssue(appId, issueId)).toMatchObject({
      title: "a",
      eventCount: 0,
      firstSeen: receivedAt,
      latestEventId: null,
    });
    expect(list).toHaveBeenCalledWith({
      appId,
      filter: {},
      fingerprint: "a",
      limit: 1,
    });

    list.mockResolvedValue([row("a")]);
    expect(await findIssue(appId, issueId)).toMatchObject({
      title: "title a",
      latestEventId: "event-a",
    });
  });
});

describe("issue routes", () => {
  const issuesPath = `/api/apps/${appId}/issues`;
  const reach = () =>
    spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: true });

  it("rejects an unauthenticated request (401), an app out of scope (404), an unknown filter, date, sort or status (400), and 404s an unknown issue and its events", async () => {
    {
      expect((await call("GET", issuesPath)).status).toBe(401);
      signIn();
      spyOn(scopeDAO, "app").mockResolvedValue(undefined);
      expect((await call("GET", issuesPath)).status).toBe(404);
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      for (const query of [
        "bogus=true",
        "after=not-a-date",
        "sort=priority",
        "statuses=archived",
        "excludedStatuses=unresolved&excludedStatuses=archived",
      ])
        expect((await call("GET", `${issuesPath}?${query}`)).status).toBe(400);
      expect(
        (await call("PATCH", `${issuesPath}/${issueId}`, { status: "closed" }))
          .status,
      ).toBe(400);
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      spyOn(issueDAO, "findById").mockResolvedValue(undefined);
      expect((await call("GET", `${issuesPath}/${issueId}`)).status).toBe(404);
      for (const tail of ["", "/events", "/histogram", "/tags/browser", "/ticket"])
        expect((await call("GET", `${issuesPath}/bad${tail}`)).status).toBe(400);
      expect((await call("GET", `${issuesPath}/${issueId}/events`)).status).toBe(
        404,
      );
      expect(
        (await call("GET", `${issuesPath}/${issueId}/histogram`)).status,
      ).toBe(404);
    }
  });

  it("names the issue an event belongs to, and 404s an event with none", async () => {
    signIn();
    reach();
    const fingerprintOf = spyOn(issueEventsDAO, "fingerprintOf");
    fingerprintOf.mockResolvedValue("a");
    spyOn(issueDAO, "findByIdentity").mockResolvedValue([issue("a")]);
    const path = `/api/apps/${appId}/events/e1/issue`;

    expect(await (await call("GET", path)).json()).toEqual({ id: "id-a" });
    expect(fingerprintOf).toHaveBeenCalledWith(appId, "e1");

    fingerprintOf.mockResolvedValue(undefined);
    expect((await call("GET", path)).status).toBe(404);
  });

  it("serves an issue's hourly counts, the top values of a tag and its events from its fingerprint, and 404s the tags of an unknown issue without reading ClickHouse", async () => {
    {
      signIn();
      reach();
      spyOn(issueDAO, "findById").mockResolvedValue(issue("a"));
      const histogram = spyOn(issueEventsDAO, "histogram").mockResolvedValue([
        { bucket: "2026-12-15 10:00:00", count: 3 },
      ]);

      const response = await call("GET", `${issuesPath}/${issueId}/histogram`);

      expect(await response.json()).toEqual({
        data: [{ bucket: "2026-12-15 10:00:00", count: 3 }],
      });
      expect(histogram).toHaveBeenCalledWith({ appId, fingerprint: "a" });
      expect(cache.cached).toHaveBeenCalledWith(keys.issues(appId), { [issueId]: expect.any(Function) });
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      spyOn(issueDAO, "findById").mockResolvedValue(issue("a"));
      const breakdown = spyOn(issueEventsDAO, "tagBreakdown").mockResolvedValue([
        { value: "Chrome 131", events: 2, users: 2 },
      ]);

      const response = await call(
        "GET",
        `${issuesPath}/${issueId}/tags/browser?limit=3`,
      );

      expect(await response.json()).toEqual({
        data: [{ value: "Chrome 131", events: 2, users: 2 }],
      });
      expect(breakdown).toHaveBeenCalledWith({
        appId,
        fingerprint: "a",
        key: "browser",
        limit: 3,
      });
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      spyOn(issueDAO, "findById").mockResolvedValue(undefined);
      const breakdown = spyOn(issueEventsDAO, "tagBreakdown");

      expect(
        (await call("GET", `${issuesPath}/${issueId}/tags/browser`)).status,
      ).toBe(404);
      expect(breakdown).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      spyOn(issueDAO, "findById").mockResolvedValue(issue("a"));
      const timeline = spyOn(issueEventsDAO, "timeline").mockResolvedValue([]);

      const response = await call(
        "GET",
        `${issuesPath}/${issueId}/events?cursor=e1`,
      );

      expect(await response.json()).toEqual({ data: [] });
      expect(timeline).toHaveBeenCalledWith({
        appId,
        fingerprint: "a",
        cursor: "e1",
        limit: 20,
      });
    }
  });

  it("sets the status in the app, stamping resolvedAt only on resolve, 404s another app's issue, and counts the app's issues by status", async () => {
    {
      signIn();
      reach();
      const update = spyOn(issueDAO, "update").mockImplementation(
        async (id, _app, data) => ({ ...issue("a"), id, ...data }),
      );
      const patch = (status: string) =>
        call("PATCH", `${issuesPath}/${issueId}`, { status });

      const resolved = (await (await patch("resolved")).json()) as {
        resolvedAt: string;
      };
      expect(Date.parse(resolved.resolvedAt)).not.toBeNaN();
      for (const status of ["ignored", "unresolved"])
        expect(await (await patch(status)).json()).toMatchObject({
          status,
          resolvedAt: null,
        });
      expect(update.mock.calls[0]!.slice(0, 2)).toEqual([issueId, appId]);

      update.mockResolvedValue(undefined);
      expect((await patch("resolved")).status).toBe(404);
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      const counts = { unresolved: 1, resolved: 2, ignored: 3 };
      spyOn(issueDAO, "countByStatus").mockResolvedValue(counts);

      expect(await (await call("GET", `${issuesPath}/counts`)).json()).toEqual(
        counts,
      );
    }
  });
});

describe("issue suggestion routes", () => {
  const path = `/api/apps/${appId}/issues/${issueId}/suggestion`;
  function reach(writable = true) {
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable });
  }

  it("reads a pending suggestion with read access, and answers 404 when none exists, validating the issue ID", async () => {
    {
      reach(false);
      const row = { text: null, model: null, refs: null, commit: null, error: null, failed: false, createdAt: receivedAt, generationId: "g" };
      const find = spyOn(issueSuggestionDAO, "find").mockResolvedValue(row);
      const response = await call("GET", path);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(row);
      expect(find).toHaveBeenCalledWith(issueId, appId);
    }
    {
      mock.clearAllMocks();
      reach();
      spyOn(issueSuggestionDAO, "find").mockResolvedValue(undefined);
      expect((await call("GET", path)).status).toBe(404);
      expect((await call("GET", path.replace(issueId, "bad"))).status).toBe(400);
    }
  });

  it("streams a suggestion's pieces through its live subject, for readers of the app only", async () => {
    const streamPath = `${path}/stream`;
    expect((await call("GET", streamPath)).status).toBe(401);
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue(undefined);
    expect((await call("GET", streamPath)).status).toBe(404);
    spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: false });
    expect((await call("GET", streamPath.replace(issueId, "bad"))).status).toBe(400);
    const lines = [new TextEncoder().encode('{"receivedAt":"x"}\n'), new TextEncoder().encode('{"offset":0}\n')];
    const read = spyOn(nats, "live").mockImplementation(async function* () { yield* lines; } as never);
    const response = await call("GET", `${streamPath}?since=2026-12-20T10:00:00.000Z`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    expect(await response.text()).toBe('{"receivedAt":"x"}\n{"offset":0}\n');
    expect(read.mock.calls[0]![0]).toBe(`benemetrics.live.suggestions.${appId}.${issueId}`);
    expect(read.mock.calls[0]![1]).toBe("2026-12-20T10:00:00.000Z");
  });

  it("uses one authorization and claim call, without the app scope lookup", async () => {
    signIn({ groups: ["team"] });
    const scope = spyOn(scopeDAO, "app");
    const claim = spyOn(issueSuggestionDAO, "claim").mockResolvedValue(503);
    expect((await call("POST", path)).status).toBe(503);
    for (const code of [202, 403, 404, 429] as const) {
      claim.mockResolvedValue(code);
      expect((await call("POST", path)).status).toBe(code);
    }
    expect(claim).toHaveBeenLastCalledWith(issueId, appId, {
      id: "user", groups: new Set(["team"]),
    });
    expect((await call("POST", path.replace(issueId, "bad"))).status).toBe(400);
    expect((await call("POST", path.replace(appId, "bad"))).status).toBe(400);
    expect(scope).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledTimes(5);
  });
});
