/**
 * Coverage for flag DAO query branches the API suites do not reach: the
 * type filter, scoped lookup and updatedAt/id pagination.
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { featureFlagDAO } from "db/dao/feature-flags";
import { projectDAO } from "db/dao/projects";
import {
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

describe("feature-flag list filters", () => {
  it("filters by type within the project", async () => {
    const ids: Record<string, string> = {};
    for (const type of ["boolean", "string"] as const) {
      const response = await admin(
        "POST",
        `/api/projects/${app.projectId}/feature-flags`,
        {
          projectId: app.projectId,
          key: `edge-${type}-${uniq()}`,
          type,
          value: type === "boolean" ? false : "a",
        },
      );
      expect(response.status).toBe(200);
      ids[type] = (await json<{ id: string }>(response)).id;
    }

    const strings = await json<Array<{ id: string }>>(
      await admin(
        "GET",
        `/api/projects/${app.projectId}/feature-flags?type=string&limit=100`,
      ),
    );
    expect(strings.map((flag) => flag.id)).toEqual([ids.string!]);
  });
});

describe("scoped flag lookup", () => {
  it("narrows servingConfig/listForScope to the project", async () => {
    const first = await projectDAO.create({ name: `Scope-${uniq()}` });
    const second = await projectDAO.create({ name: `Scope-${uniq()}` });
    const key = `scoped-${uniq()}`;
    const flag = await featureFlagDAO.create({
      projectId: first.id,
      key,
      type: "boolean",
    });
    const other = await featureFlagDAO.create({
      projectId: second.id,
      key,
      type: "boolean",
    });

    const config = await featureFlagDAO.servingConfig(first.id);
    expect(config!.flags.map((entry) => entry.id)).toEqual([flag.id]);
    expect(config!.etag).toMatch(/^"[0-9a-f]{32}"$/);

    const none = await featureFlagDAO.servingConfig(crypto.randomUUID());
    expect(none).toBeUndefined();

    const listed = await featureFlagDAO.listForScope(first.id);
    expect(listed.some((entry) => entry.id === flag.id)).toBe(true);
    expect(listed.some((entry) => entry.id === other.id)).toBe(false);
  });

  it("paginates flags by updatedAt then id", async () => {
    const project = await projectDAO.create({ name: `Page-${uniq()}` });
    const base = {
      projectId: project.id,
      type: "boolean",
    };
    const older = await featureFlagDAO.create({
      ...base,
      key: `page-old-${uniq()}`,
      updatedAt: "2025-01-01T00:00:00.000Z",
    });
    const middle = await featureFlagDAO.create({
      ...base,
      key: `page-mid-${uniq()}`,
      updatedAt: "2025-01-02T00:00:00.000Z",
    });
    const newer = await featureFlagDAO.create({
      ...base,
      key: `page-new-${uniq()}`,
      updatedAt: "2025-01-03T00:00:00.000Z",
    });

    const first = await featureFlagDAO.list({
      projectId: project.id,
      limit: 1,
    });
    expect(first.map((row) => row.id)).toEqual([newer!.id]);

    const second = await featureFlagDAO.list({
      projectId: project.id,
      limit: 1,
      cursor: first[0]!.id,
    });
    expect(second.map((row) => row.id)).toEqual([middle!.id]);

    const third = await featureFlagDAO.list({
      projectId: project.id,
      limit: 1,
      cursor: second[0]!.id,
    });
    expect(third.map((row) => row.id)).toEqual([older!.id]);
  });
});
