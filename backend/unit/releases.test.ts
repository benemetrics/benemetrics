/**
 * The release list: ClickHouse's per-release aggregates, with each
 * release's issues classified from their state in Postgres.
 */
import { describe, expect, it, spyOn } from "bun:test";
import { issueDAO } from "db/dao/issues";
import { scopeDAO } from "db/dao/permissions/scope";
import { releaseEventsDAO } from "clickhouse";
import type { ReleaseData } from "clickhouse/dao/releases";
import { summarizeReleases } from "../domain/releases";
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
  fatalCount: 0,
  replayCount: 0,
  sessionCount: 0,
  crashedSessionCount: 0,
  trend: [],
});
const state = (
  fingerprint: string,
  firstRelease: string,
  status = "unresolved",
  resolvedAt: string | null = null,
) => ({ fingerprint, firstRelease, status, resolvedAt });

describe("summarizeReleases", () => {
  it("counts a release's new, regressed and unresolved issues, skipping deleted ones", () => {
    const [summary] = summarizeReleases(
      [
        release("2.0", [
          { fingerprint: "new", firstSeen: "2026-12-05T00:00:00.000Z" },
          // Seen in 2.0 after it was resolved: a regression.
          { fingerprint: "regressed", firstSeen: "2026-12-05T00:00:00.000Z" },
          // Resolved after its 2.0 occurrence: not a regression.
          { fingerprint: "fixed", firstSeen: "2026-12-01T00:00:00.000Z" },
          { fingerprint: "old", firstSeen: "2026-12-05T00:00:00.000Z" },
          { fingerprint: "deleted", firstSeen: "2026-12-05T00:00:00.000Z" },
        ]),
      ],
      [
        state("new", "2.0"),
        state("regressed", "1.0", "unresolved", "2026-12-03T00:00:00.000Z"),
        state("fixed", "1.0", "resolved", "2026-12-03T00:00:00.000Z"),
        state("old", "1.0", "ignored"),
      ],
    );

    expect(summary).toMatchObject({
      version: "2.0",
      issueCount: 4,
      newIssueCount: 1,
      regressedIssueCount: 1,
      unresolvedIssueCount: 2,
    });
    expect(summary).not.toHaveProperty("issues");
  });
});

describe("release route", () => {
  it("looks up each issue state once across the app's releases", async () => {
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: false });
    const issue = { fingerprint: "a", firstSeen: "2026-12-05T00:00:00.000Z" };
    const list = spyOn(releaseEventsDAO, "list").mockResolvedValue([
      release("2.0", [issue]),
      release("1.0", [issue]),
    ]);
    const states = spyOn(issueDAO, "findByIdentity").mockResolvedValue([
      state("a", "1.0") as never,
    ]);

    const response = await call("GET", `/api/apps/${appId}/releases`);

    expect(list).toHaveBeenCalledWith(projectId, appId);
    expect(states).toHaveBeenCalledWith(appId, ["a"]);
    expect(
      ((await response.json()) as { newIssueCount: number }[]).map(
        ({ newIssueCount }) => newIssueCount,
      ),
    ).toEqual([0, 1]);
  });

  it("404s an app out of scope, such as a deleted one", async () => {
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue(undefined);
    expect((await call("GET", `/api/apps/${appId}/releases`)).status).toBe(404);
  });
});
