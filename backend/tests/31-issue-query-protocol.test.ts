/**
 * API Test: the issue query protocol.
 *
 * Exercises every grammar term, the sorts and the cursor pagination of the
 * ClickHouse issue scan through the list endpoint. The merge with the issue
 * state, the paging limits and the validation are unit tested
 * (backend/unit/issues.test.ts).
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { forget, keys } from "../cache";
import { TEST_ORIGIN, issueUrl, makeApiRequest, uniq } from "./test-helpers";
import type { IssueFilter } from "../domain/issue-types";
import { issueDAO } from "db/dao/issues";
import { projectDAO } from "db/dao/projects";
import { issueEventsDAO } from "clickhouse";

const apiRequest = makeApiRequest(() => TEST_ORIGIN);

const createApp = async (projectId: string, name: string) =>
  (await (
    await apiRequest("POST", `/api/projects/${projectId}/apps`, {
      name,
      platform: "frontend",
    })
  ).json()) as { id: string };

interface IssueRow {
  id: string;
  appId: string;
  fingerprint: string;
  title: string;
  culprit: string | null;
  level: string;
  type: string;
  firstRelease: string | null;
  lastRelease: string | null;
  status: string;
  eventCount: number;
}

interface ListResponse {
  data: IssueRow[];
  meta: { sort: string; nextCursor?: string };
}

// The test database is shared by the whole suite, so every query is
// scoped to the project this file created.
async function listRaw(
  appId: string,
  filter: IssueFilter,
  sort?: string,
): Promise<ListResponse> {
  const params: Record<string, string> = { limit: "50" };
  if (sort) params.sort = sort;
  const response = await apiRequest("GET", issueUrl(appId, filter, params));
  expect(response.status).toBe(200);
  return (await response.json()) as ListResponse;
}

async function list(
  filter: IssueFilter = {},
  sort?: string,
): Promise<ListResponse> {
  return listRaw(appId, filter, sort);
}

async function seedIssue(
  targetAppId: string,
  targetProjectId: string,
  fingerprint: string,
  title: string,
  options: {
    level?: string;
    type?: string;
    at?: string;
    count?: number;
    release?: string;
    environment?: string;
    users?: string[];
    tags?: Record<string, string>;
  } = {},
): Promise<string> {
  const at = options.at ?? new Date().toISOString();
  const release = options.release ?? "1.0.0";
  const row = await issueDAO.insert({
    appId: targetAppId,
    fingerprint,
    release,
    receivedAt: at,
  });
  await issueEventsDAO.insert(
    Array.from({ length: options.count ?? 1 }, (_, index) => ({
      appId: targetAppId,
      projectId: targetProjectId,
      eventId: `${fingerprint}:${index}:${uniq()}`,
      messageId: `${fingerprint}:${index}`,
      fingerprint,
      title,
      culprit: "app.js:12",
      type: options.type ?? "error",
      level: options.level ?? "error",
      release,
      environment: options.environment ?? "production",
      user: options.users?.[index % options.users.length] ?? "",
      replayId: "",
      tags: options.tags ?? {},
      // One second apart: the first event is first seen, the last last seen.
      receivedAt: new Date(Date.parse(at) + index * 1000).toISOString(),
    })),
  );
  return row!.id;
}

let appId = "";
let otherAppId = "";
let betaId = "";
// alpha: 5 events t0..t0+4s, one user; beta: 3 events t0+1..t0+3s, three
// users; gamma: 1 event at t0+2s. Every sort orders them differently.
const t0 = Date.now() - 60_000;
const atSecond = (seconds: number) =>
  new Date(t0 + seconds * 1000).toISOString();

function fingerprints(result: ListResponse): string[] {
  return result.data.map((row) => row.fingerprint);
}

// First release comes from ClickHouse: the release of the issue's earliest
// retained event, even when that event is stored after a later one.
it("uses the earliest retained ClickHouse event for first release", async () => {
  const project = await projectDAO.create({
    name: `FirstRelease-${uniq()}`,
    description: "",
  });
  const app = await createApp(project.id, "First release");
  const fingerprint = `first-${uniq()}`;
  const hoursAgo = (hours: number) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();
  await seedIssue(app.id, project.id, fingerprint, "Failure", {
    at: hoursAgo(1),
    release: "2.0.0",
  });
  await seedIssue(app.id, project.id, fingerprint, "Failure", {
    at: hoursAgo(2),
    release: "1.0.0",
  });
  const list = await listRaw(app.id, {});
  expect(list.data[0]?.firstRelease).toBe("1.0.0");
});

beforeAll(async () => {
  const project = await projectDAO.create({
    name: `QueryProj-${uniq()}`,
    description: "",
  });
  // Written past the API, so retire the cached scopes by hand.
  await forget(keys.scopes);
  const app = await createApp(project.id, "Query App");
  appId = app.id;

  const other = await createApp(project.id, "Other Query App");
  otherAppId = other.id;

  await seedIssue(appId, project.id, "msg:alpha", "Alpha failure", {
    at: atSecond(0),
    count: 5,
    users: ["u-alpha"],
    tags: { region: "eu" },
  });
  betaId = await seedIssue(appId, project.id, "msg:beta", "Beta failure", {
    at: atSecond(1),
    count: 3,
    level: "warning",
    release: "2.0.0",
    environment: "staging",
    users: ["u-beta-1", "u-beta-2", "u-beta-3"],
    tags: { region: "us" },
  });
  await seedIssue(appId, project.id, "msg:gamma", "Gamma failure", {
    at: atSecond(2),
    type: "message",
    users: ["u-gamma"],
  });
  await seedIssue(otherAppId, project.id, "msg:delta", "Delta failure", {
    count: 5,
  });
});

describe("Issue query protocol", () => {
  it("lists every issue newest-first by default, scoped to the app", async () => {
    const result = await list();
    expect(result.meta.sort).toBe("new");
    expect(fingerprints(result)).toEqual([
      "msg:alpha",
      "msg:beta",
      "msg:gamma",
    ]);

    const other = await listRaw(otherAppId, {});
    expect(fingerprints(other)).toEqual(["msg:delta"]);
  });

  it("filters by status and restores it", async () => {
    await apiRequest("PATCH", `/api/apps/${appId}/issues/${betaId}`, {
      status: "resolved",
    });
    try {
      expect(fingerprints(await list({ statuses: ["resolved"] }))).toEqual([
        "msg:beta",
      ]);
      expect(
        fingerprints(await list({ excludedStatuses: ["resolved"] })),
      ).toEqual(["msg:alpha", "msg:gamma"]);
    } finally {
      await apiRequest("PATCH", `/api/apps/${appId}/issues/${betaId}`, {
        status: "unresolved",
      });
    }
  });

  it("filters by each event attribute, included and excluded", async () => {
    const cases: Array<[IssueFilter, string[]]> = [
      [{ types: ["message"] }, ["msg:gamma"]],
      [{ excludedTypes: ["message"] }, ["msg:alpha", "msg:beta"]],
      [{ levels: ["warning"] }, ["msg:beta"]],
      [{ excludedLevels: ["warning"] }, ["msg:alpha", "msg:gamma"]],
      [{ releases: ["2.0.0"] }, ["msg:beta"]],
      [{ excludedReleases: ["2.0.0"] }, ["msg:alpha", "msg:gamma"]],
      [{ environments: ["staging"] }, ["msg:beta"]],
      [{ excludedEnvironments: ["staging"] }, ["msg:alpha", "msg:gamma"]],
      [{ users: ["u-alpha"] }, ["msg:alpha"]],
      [{ excludedUsers: ["u-alpha"] }, ["msg:beta", "msg:gamma"]],
      [{ tags: ["region:us"] }, ["msg:beta"]],
      [{ excludedTags: ["region:us"] }, ["msg:alpha", "msg:gamma"]],
    ];
    for (const [filter, expected] of cases) {
      expect({ filter, got: fingerprints(await list(filter)) }).toEqual({
        filter,
        got: expected,
      });
    }
  });

  it("filters by the occurrence count", async () => {
    expect(fingerprints(await list({ timesSeenMin: 3 }))).toEqual([
      "msg:alpha",
      "msg:beta",
    ]);
    expect(
      fingerprints(await list({ timesSeenMin: 3, timesSeenMax: 3 })),
    ).toEqual(["msg:beta"]);
    expect(fingerprints(await list({ timesSeenMax: 4 }))).toEqual([
      "msg:beta",
      "msg:gamma",
    ]);
  });

  it("filters by the last-seen bounds", async () => {
    // Last seen: alpha t0+4s, beta t0+3s, gamma t0+2s.
    expect(fingerprints(await list({ after: atSecond(3.5) }))).toEqual([
      "msg:alpha",
    ]);
    expect(fingerprints(await list({ until: atSecond(2.5) }))).toEqual([
      "msg:gamma",
    ]);
    expect(
      fingerprints(await list({ after: atSecond(2.5), until: atSecond(3.5) })),
    ).toEqual(["msg:beta"]);
  });

  it("searches the free text", async () => {
    expect(fingerprints(await list({ text: ["Alpha"] }))).toEqual([
      "msg:alpha",
    ]);
    // The culprit is searched too.
    expect(await list({ text: ["app.js:12"] })).toMatchObject({
      data: { length: 3 },
    });
    expect(fingerprints(await list({ excludedText: ["Alpha"] }))).toEqual([
      "msg:beta",
      "msg:gamma",
    ]);
  });

  it("orders and paginates every sort without duplicates", async () => {
    const expected = {
      new: ["msg:alpha", "msg:beta", "msg:gamma"],
      frequent: ["msg:alpha", "msg:beta", "msg:gamma"],
      "first-seen": ["msg:gamma", "msg:beta", "msg:alpha"],
      // Ties on the user count fall back to the fingerprint, descending.
      users: ["msg:beta", "msg:gamma", "msg:alpha"],
    };
    for (const [sort, order] of Object.entries(expected)) {
      const first = await apiRequest(
        "GET",
        issueUrl(appId, {}, { limit: "2", sort }),
      );
      expect(first.status).toBe(200);
      const page = (await first.json()) as ListResponse;

      const second = await apiRequest(
        "GET",
        issueUrl(
          appId,
          {},
          { limit: "2", sort, cursor: page.meta.nextCursor! },
        ),
      );
      expect(second.status).toBe(200);
      const next = (await second.json()) as ListResponse;
      expect({
        sort,
        order: [...fingerprints(page), ...fingerprints(next)],
      }).toEqual({ sort, order });
      expect(next.meta.nextCursor).toBeUndefined();
    }
  });
});
