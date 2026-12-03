/**
 * API Test: remaining whole endpoints that had no unit coverage.
 *
 *   - the 404 and generic-500 error mapping
 *   - GET  /favicon.ico and GET /robots.txt
 *   - GET  /api/projects/:id/apps
 *   - alert rule PATCH validation
 */

import { describe, it, expect, beforeAll, spyOn } from "bun:test";
import { projectDAO } from "db/dao/projects";
import {
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  type TestApp,
  makeApiRequest,
  uniq,
  json,
} from "./test-helpers";
const admin = makeApiRequest(() => TEST_ORIGIN);

let app: TestApp;

beforeAll(async () => {
  app = await startTestApp();
});

describe("Global error handling", () => {
  it("answers an unknown route with 404", async () => {
    const response = await fetch(`${TEST_ORIGIN}/api/definitely-not-a-route`);
    expect(response.status).toBe(404);
    expect(await json<unknown>(response)).toEqual({ error: "Not found" });
  });

  it("maps an unexpected error to a generic 500", async () => {
    spyOn(projectDAO, "findById").mockRejectedValueOnce(
      new Error("connection reset: secret detail"),
    );
    const response = await admin("GET", `/api/projects/${app.projectId}`);
    expect(response.status).toBe(500);
    expect(await json<unknown>(response)).toEqual({
      error: "Internal Server Error",
    });
  });
});

describe("Root assets", () => {
  it("serves favicon.ico and robots.txt", async () => {
    for (const [path, type] of [
      ["/favicon.ico", "image/x-icon"],
      ["/robots.txt", "text/plain"],
    ]) {
      const response = await fetch(`${TEST_ORIGIN}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toStartWith(type!);
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
  });
});

describe("Project apps listing", () => {
  it("lists the apps of a project and paginates", async () => {
    const created = await admin("POST", `/api/projects/${app.projectId}/apps`, {
      name: `Listed-${uniq()}`,
      platform: "frontend",
    });
    expect(created.status).toBe(200);
    const createdApp = await json<{ id: string }>(created);

    const listed = await json<Array<{ id: string }>>(
      await admin("GET", `/api/projects/${app.projectId}/apps`),
    );
    expect(listed.some((entry) => entry.id === app.appId)).toBe(true);
    expect(listed.some((entry) => entry.id === createdApp.id)).toBe(true);

    const page = await json<Array<{ id: string }>>(
      await admin("GET", `/api/projects/${app.projectId}/apps?limit=1`),
    );
    expect(page.length).toBe(1);
  });

  it("lists no apps for an unknown project", async () => {
    const listed = await admin(
      "GET",
      `/api/projects/${crypto.randomUUID()}/apps`,
    );
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([]);
  });
});

describe("Alert rule patch validation", () => {
  it("rejects metric fields when patching to an issue trigger (400)", async () => {
    const rule = await json<{ id: string; appId: string }>(
      await admin("POST", `/api/apps/${app.appId}/rules`, {
        name: `switch-${uniq()}`,
        metric: "error_count",
        operator: "gt",
        threshold: 1,
        windowSeconds: 60,
      }),
    );

    const response = await admin(
      "PATCH",
      `/api/apps/${rule.appId}/rules/${rule.id}`,
      {
        trigger: "new_issue",
        metric: "error_count",
      },
    );
    expect(response.status).toBe(400);
  });
});
