/**
 * API Test: the top values of an issue's tag, read from ClickHouse.
 */

import { beforeAll, describe, expect, it } from "bun:test";
import { forget, keys } from "../cache";
import { TEST_ORIGIN, makeApiRequest, uniq } from "./test-helpers";
import { issueDAO } from "db/dao/issues";
import { projectDAO } from "db/dao/projects";
import { issueEventsDAO } from "clickhouse";

const apiRequest = makeApiRequest(() => TEST_ORIGIN);

let appId = "";
let issueId = "";
let otherAppId = "";
let otherIssueId = "";

async function seed(
  app: string,
  project: string,
  fingerprint: string,
  events: { user: string; tags: Record<string, string> }[],
) {
  const row = await issueDAO.insert({
    appId: app,
    fingerprint,
    release: "1.0.0",
    receivedAt: new Date().toISOString(),
  });
  await issueEventsDAO.insert(
    events.map((event, index) => ({
      appId: app,
      projectId: project,
      eventId: `${fingerprint}:${index}:${uniq()}`,
      messageId: `${fingerprint}:${index}`,
      fingerprint,
      title: "Failure",
      culprit: "app.js:12",
      type: "error",
      level: "error",
      release: "1.0.0",
      environment: "production",
      user: event.user,
      replayId: "",
      tags: event.tags,
      receivedAt: new Date(Date.now() - 60_000 + index * 1000).toISOString(),
    })),
  );
  return row!.id;
}

async function breakdown(app: string, issue: string, key: string, limit?: number) {
  const response = await apiRequest(
    "GET",
    `/api/apps/${app}/issues/${issue}/tags/${key}${limit ? `?limit=${limit}` : ""}`,
  );
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : { data: [] }) as { data: unknown[] } };
}

beforeAll(async () => {
  const project = await projectDAO.create({ name: `Tags-${uniq()}`, description: "" });
  await forget(keys.scopes);
  const create = async (name: string) =>
    ((await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, { name, platform: "frontend" })
    ).json()) as { id: string }).id;
  appId = await create("Tags app");
  otherAppId = await create("Other tags app");
  issueId = await seed(appId, project.id, "tags:one", [
    { user: "u1", tags: { browser: "Chrome 131" } },
    { user: "u2", tags: { browser: "Chrome 131" } },
    { user: "u1", tags: { browser: "Safari 17" } },
    { user: "u3", tags: {} },
  ]);
  await seed(appId, project.id, "tags:two", [{ user: "u9", tags: { browser: "Opera 99" } }]);
  otherIssueId = await seed(otherAppId, project.id, "tags:other", [
    { user: "u1", tags: { browser: "Brave 1" } },
  ]);
});

describe("the tag breakdown of an issue", () => {
  it("counts events and users per value of the tag, most events first", async () => {
    const { status, body } = await breakdown(appId, issueId, "browser");

    expect(status).toBe(200);
    expect(body.data).toEqual([
      { value: "Chrome 131", events: 2, users: 2 },
      { value: "Safari 17", events: 1, users: 1 },
    ]);
  });

  it("returns only the top values asked for", async () => {
    expect((await breakdown(appId, issueId, "browser", 1)).body.data).toEqual([
      { value: "Chrome 131", events: 2, users: 2 },
    ]);
  });

  it("returns nothing for a tag no event of the issue has", async () => {
    expect((await breakdown(appId, issueId, "os")).body.data).toEqual([]);
  });

  it("does not read another app's issue", async () => {
    expect((await breakdown(appId, otherIssueId, "browser")).status).toBe(404);
    expect((await breakdown(otherAppId, otherIssueId, "browser")).body.data).toEqual([
      { value: "Brave 1", events: 1, users: 1 },
    ]);
  });
});
