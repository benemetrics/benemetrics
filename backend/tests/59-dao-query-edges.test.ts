/**
 * Coverage for flag DAO query branches the API suites do not reach: the
 * type and search filters, segment flag counts, scoped lookup and
 * updatedAt/id pagination.
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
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
  it("pages the flags using a group and scopes the lookup to the project", async () => {
    const project = await projectDAO.create({ name: `Group-flags-${uniq()}` });
    const other = await projectDAO.create({ name: `Other-${uniq()}` });
    const group = await segmentDAO.create({
      projectId: project.id,
      name: "audience",
    });
    const first = await featureFlagDAO.create({
      projectId: project.id,
      key: `first-${uniq()}`,
      type: "boolean",
      segments: [group.id],
    });
    const second = await featureFlagDAO.create({
      projectId: project.id,
      key: `second-${uniq()}`,
      type: "boolean",
      segments: [group.id],
    });
    await featureFlagDAO.create({
      projectId: project.id,
      key: `unrelated-${uniq()}`,
      type: "boolean",
    });
    const url = `/api/projects/${project.id}/feature-flags/segments/${group.id}/flags`;
    const page = await json<Array<{ id: string; key: string }>>(
      await admin("GET", `${url}?limit=1`),
    );
    const next = await json<Array<{ id: string; key: string }>>(
      await admin("GET", `${url}?limit=1&cursor=${page[0]!.id}`),
    );
    expect([...page, ...next].map((flag) => flag.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    expect(page[0]?.key).toBeDefined();
    expect(
      await segmentDAO.listFlags({ projectId: other.id, segmentId: group.id }),
    ).toEqual([]);
  });

  it("loads attached groups outside the current page with their rules, scoped to the project", async () => {
    const project = await projectDAO.create({ name: `Audience-${uniq()}` });
    const other = await projectDAO.create({ name: `Other-${uniq()}` });
    const rule = {
      attribute: "user.country",
      operator: "equals" as const,
      value: "PT",
    };
    await segmentDAO.create({
      projectId: project.id,
      name: "first",
      rules: [rule],
    });
    await segmentDAO.create({
      projectId: project.id,
      name: "second",
      rules: [rule],
    });
    const all = await segmentDAO.list({ projectId: project.id });
    const page = await segmentDAO.list({ projectId: project.id, limit: 1 });
    const hidden = all.find((group) => group.id !== page[0]?.id)!;
    const flag = await featureFlagDAO.create({
      projectId: project.id,
      key: `audience-${uniq()}`,
      type: "boolean",
      segments: [hidden.id],
    });
    expect(await segmentDAO.listForFlag(flag.id, project.id)).toMatchObject([
      { id: hidden.id, name: hidden.name, rules: [rule] },
    ]);
    expect(await segmentDAO.listForFlag(flag.id, other.id)).toEqual([]);
  });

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

  it("rejects a malformed cursor or winner id list with 400", async () => {
    const base = `/api/projects/${app.projectId}/feature-flags`;
    const uuid = crypto.randomUUID();
    for (const path of [
      `${base}?cursor=${uuid}`,
      `${base}?cursor=2025-13-01T00:00:00Z%7C${uuid}`,
      `${base}?cursor=2025-01-01T00:00:00Z%7Cnope`,
      `${base}/winners?ids=nope`,
      `${base}/winners?ids=${Array.from({ length: 51 }, () => uuid).join("%7C")}`,
    ])
      expect((await admin("GET", path)).status).toBe(400);
    expect(
      (
        await admin(
          "GET",
          `${base}?cursor=1970-01-01T00:00:00.000000Z%7C${uuid}`,
        )
      ).status,
    ).toBe(200);
  });

  it("searches the key and the description", async () => {
    const project = await projectDAO.create({ name: `Search-${uniq()}` });
    const byKey = await featureFlagDAO.create({
      projectId: project.id,
      key: `checkout-${uniq()}`,
      type: "boolean",
    });
    const byDescription = await featureFlagDAO.create({
      projectId: project.id,
      key: `other-${uniq()}`,
      description: "New Checkout page",
      type: "boolean",
    });
    await featureFlagDAO.create({
      projectId: project.id,
      key: `unrelated-${uniq()}`,
      type: "boolean",
    });
    const found = await featureFlagDAO.list({
      projectId: project.id,
      search: "CHECKOUT",
    });
    expect(found.map((flag) => flag.id).sort()).toEqual(
      [byKey.id, byDescription.id].sort(),
    );
  });

  it("counts the flags that target each segment", async () => {
    const project = await projectDAO.create({ name: `Count-${uniq()}` });
    const used = await segmentDAO.create({
      projectId: project.id,
      name: "used",
    });
    const unused = await segmentDAO.create({
      projectId: project.id,
      name: "unused",
    });
    for (const key of ["a", "b"])
      await featureFlagDAO.create({
        projectId: project.id,
        key: `${key}-${uniq()}`,
        type: "boolean",
        segments: [used.id],
      });
    const listed = await segmentDAO.list({ projectId: project.id });
    expect(
      Object.fromEntries(listed.map((row) => [row.id, row.flagCount])),
    ).toEqual({ [used.id]: 2, [unused.id]: 0 });
  });
});

describe("scoped flag lookup", () => {
  it("narrows servingConfig and countByStatus to the project", async () => {
    const first = await projectDAO.create({ name: `Scope-${uniq()}` });
    const second = await projectDAO.create({ name: `Scope-${uniq()}` });
    const key = `scoped-${uniq()}`;
    const flag = await featureFlagDAO.create({
      projectId: first.id,
      key,
      type: "boolean",
    });
    await featureFlagDAO.create({
      projectId: second.id,
      key,
      type: "boolean",
    });

    const config = await featureFlagDAO.servingConfig(first.id);
    expect(config!.flags.map((entry) => entry.id)).toEqual([flag.id]);
    expect(config!.etag).toMatch(/^"[0-9a-f]{32}"$/);

    const none = await featureFlagDAO.servingConfig(crypto.randomUUID());
    expect(none).toBeUndefined();

    expect(await featureFlagDAO.countByStatus(first.id)).toEqual([
      { status: "draft", count: 1 },
    ]);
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
      cursor: first[0]!.cursor.split("|") as [string, string],
    });
    expect(second.map((row) => row.id)).toEqual([middle!.id]);

    const third = await featureFlagDAO.list({
      projectId: project.id,
      limit: 1,
      cursor: second[0]!.cursor.split("|") as [string, string],
    });
    expect(third.map((row) => row.id)).toEqual([older!.id]);
    // The cursor holds its position after its row is edited.
    const savedCursor = second[0]!.cursor.split("|") as [string, string];
    await featureFlagDAO.updateMerged(middle.id, project.id, () => ({
      description: "edited",
    }));
    const afterEdit = await featureFlagDAO.list({
      projectId: project.id,
      limit: 1,
      cursor: savedCursor,
    });
    expect(afterEdit.map((row) => row.id)).toEqual([older.id]);
  });

  it("keeps timestamp precision when paging flags within the same millisecond", async () => {
    const project = await projectDAO.create({ name: `Precision-${uniq()}` });
    const older = await featureFlagDAO.create({
      projectId: project.id,
      key: `older-${uniq()}`,
      type: "boolean",
      updatedAt: "2025-01-01T00:00:00.123400Z",
    });
    const newer = await featureFlagDAO.create({
      projectId: project.id,
      key: `newer-${uniq()}`,
      type: "boolean",
      updatedAt: "2025-01-01T00:00:00.123900Z",
    });
    const first = await featureFlagDAO.list({
      projectId: project.id,
      limit: 1,
    });
    expect(first[0]?.id).toBe(newer.id);
    const next = await featureFlagDAO.list({
      projectId: project.id,
      limit: 1,
      cursor: first[0]!.cursor.split("|") as [string, string],
    });
    expect(next.map((row) => row.id)).toEqual([older.id]);
  });
});
