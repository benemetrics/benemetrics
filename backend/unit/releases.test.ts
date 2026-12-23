/**
 * The release list: ClickHouse's per-release aggregates, with each
 * release's issues classified from their state in Postgres.
 */
import type { IssueStatus } from "shared/issues";
import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { issueDAO } from "db/dao/issues";
import { scopeDAO } from "db/dao/permissions/scope";
import { releaseEventsDAO } from "clickhouse";
import type { ReleaseData } from "clickhouse/dao/releases";
import { summarizeReleases } from "../domain/releases";
import * as cache from "../cache";
import { call, signIn } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const projectId = "0190f5a0-0000-7000-8000-000000000001";

const release = (
  version: string,
  issues: ReleaseData["issues"],
): ReleaseData => ({
  version,
  eventCount: issues.length,
  firstSeen: "2026-12-01T00:00:00.000Z",
  lastSeen: "2026-12-02T00:00:00.000Z",
  issues,
  userCount: 0,
  environments: [],
  replayCount: 0,
  sessionCount: 0,
  crashedSessionCount: 0,
  trend: [],
});
const state = (fingerprint: string, regressedReleases: string[] = [], status: IssueStatus = "unresolved") => ({ fingerprint, status, regressedReleases });

describe("summarizeReleases", () => {
  it("classifies existing issues and gives regression priority over new", () => {
    const [summary] = summarizeReleases(
      [release("2.0", [
        { fingerprint: "new", isNew: true, fatal: true },
        { fingerprint: "regressed", isNew: true, fatal: false },
        { fingerprint: "fixed", isNew: false, fatal: false },
        { fingerprint: "deleted", isNew: true, fatal: true },
      ])],
      [state("new"), state("regressed", ["2.0"]), state("fixed", [], "resolved")],
    );
    expect(summary).toMatchObject({ issueCount: 3, newIssueCount: 1, regressedIssueCount: 1, unresolvedIssueCount: 2, fatalCount: 1 });
    expect(summary).not.toHaveProperty("issues");
  });
});

describe("release route", () => {
  it("looks up each issue state once across the app's releases and caches the crash-free figures and release totals per app", async () => {
    {
      signIn();
      spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: false });
      const issue = { fingerprint: "a", isNew: true, fatal: false };
      const list = spyOn(releaseEventsDAO, "list").mockResolvedValue([
        release("2.0", [issue]),
        release("1.0", [issue]),
      ]);
      const states = spyOn(issueDAO, "findReleaseStates").mockResolvedValue([
        state("a"),
      ]);

      const response = await call("GET", `/api/apps/${appId}/releases`);

      expect(list).toHaveBeenCalledWith(projectId, appId, { limit: 20, after: undefined });
      expect(states).toHaveBeenCalledWith(appId, ["a"]);
      expect(
        ((await response.json()) as { data: { newIssueCount: number }[] }).data.map(
          ({ newIssueCount }) => newIssueCount,
        ),
      ).toEqual([1, 1]);
    }
    {
      mock.clearAllMocks();
      signIn();
      spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: false });
      spyOn(releaseEventsDAO, "crashFree").mockResolvedValue({ sessionCount: 4, crashedSessionCount: 1 });
      spyOn(releaseEventsDAO, "totals").mockResolvedValue({ active: 1, dead: 2, eventCount: 3 });
      const cached = spyOn(cache, "cached");
      cached.mockClear();

      expect(await (await call("GET", `/api/apps/${appId}/crash-free`)).json()).toEqual({ sessionCount: 4, crashedSessionCount: 1 });
      expect(await (await call("GET", `/api/apps/${appId}/releases/totals`)).json()).toEqual({ active: 1, dead: 2, eventCount: 3 });
      expect(cached.mock.calls.filter(([root]) => root.startsWith("releases:")).map(([root, loads]) => [root, Object.keys(loads)])).toEqual([
        [`releases:${projectId}:${appId}`, ["crashFree"]],
        [`releases:${projectId}:${appId}`, ["totals"]],
      ]);
    }
  });

  it("404s an app out of scope, such as a deleted one", async () => {
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue(undefined);
    expect((await call("GET", `/api/apps/${appId}/releases`)).status).toBe(404);
  });

  it("passes a valid cursor to the list and rejects a malformed one (400)", async () => {
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: false });
    const list = spyOn(releaseEventsDAO, "list").mockResolvedValue([]);
    spyOn(issueDAO, "findReleaseStates").mockResolvedValue([]);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const after = { firstSeen: "2026-12-01T00:00:00.000Z", version: "2.0" };
    expect((await call("GET", `/api/apps/${appId}/releases?cursor=${encode(after)}`)).status).toBe(200);
    expect(list).toHaveBeenLastCalledWith(projectId, appId, { limit: 20, after });
    for (const cursor of [
      "not-json",
      encode({ firstSeen: "2026-12-01", version: "2.0" }),
      encode({ firstSeen: after.firstSeen, version: "" }),
      encode({ firstSeen: after.firstSeen, version: "x".repeat(201) }),
      encode({ version: "2.0" }),
      encode(null),
    ])
      expect((await call("GET", `/api/apps/${appId}/releases?cursor=${cursor}`)).status).toBe(400);
  });
});
