/**
 * DAO branch coverage that is hard to reach through the HTTP surface:
 * segment updates and pagination, flag list filters and scoped deletes,
 * and source-map token use tracking.
 */
import { describe, it, expect } from "bun:test";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { sourceMapTokenDAO } from "db/dao/source-maps/tokens";
import { uniq } from "./test-helpers";

async function makeProject() {
  return projectDAO.create({ name: `Cov-${uniq()}` });
}

async function makeApp(projectId: string) {
  return appDAO.create({
    projectId,
    name: `Cov App ${uniq()}`,
    platform: "javascript",
  });
}

describe("segmentDAO branches", () => {
  it("updates a segment and its merged form", async () => {
    const project = await makeProject();
    const segment = await segmentDAO.create({
      projectId: project.id,
      name: `before-${uniq()}`,
      description: "",
      rules: [],
    });

    const merged = await segmentDAO.update(segment.id, { name: "merged" });
    expect(merged?.name).toBe("merged");
    // Empty patch returns the current row untouched.
    expect((await segmentDAO.update(segment.id, {}))?.name).toBe("merged");

    // Missing rows are a no-op.
    expect(
      await segmentDAO.update(crypto.randomUUID(), { name: "nope" }),
    ).toBeUndefined();
    expect(await segmentDAO.findById(crypto.randomUUID())).toBeUndefined();
  });

  it("lists by project, scope and cursor", async () => {
    const project = await makeProject();
    for (let index = 0; index < 3; index += 1) {
      await segmentDAO.create({
        projectId: project.id,
        name: `list-${index}-${uniq()}`,
        description: "",
        rules: [],
      });
    }

    const first = await segmentDAO.list({ projectId: project.id, limit: 1 });
    expect(first).toHaveLength(1);
    const next = await segmentDAO.list({
      projectId: project.id,
      limit: 1,
      cursor: first[0]!.id,
    });
    expect(next[0]?.id).not.toBe(first[0]!.id);

    expect(await segmentDAO.list({ projectIds: [] })).toEqual([]);
    expect(await segmentDAO.list({ projectIds: [project.id] })).toHaveLength(3);
  });
});

describe("featureFlagDAO branches", () => {
  it("lists with filters and an empty scope", async () => {
    const project = await makeProject();
    for (let index = 0; index < 3; index += 1) {
      await featureFlagDAO.create({
        projectId: project.id,
        key: `cov-${index}-${uniq()}`,
        type: "boolean",
      });
    }

    expect(
      (
        await featureFlagDAO.list({
          projectId: project.id,
          status: "draft",
          type: "boolean",
          search: "cov-",
        })
      ).length,
    ).toBe(3);
    expect(await featureFlagDAO.list({ projectIds: [] })).toEqual([]);
    expect(
      (await featureFlagDAO.list({ projectIds: [project.id] })).length,
    ).toBe(3);
    expect(
      await featureFlagDAO.list({
        projectId: project.id,
        cursor: crypto.randomUUID(),
      }),
    ).toEqual([]);
  });

  it("updates variants and segments and respects delete scope", async () => {
    const project = await makeProject();
    const other = await makeProject();
    const segment = await segmentDAO.create({
      projectId: project.id,
      name: `cov-seg-${uniq()}`,
      description: "",
      rules: [],
    });
    const flag = await featureFlagDAO.create({
      projectId: project.id,
      key: `update-${uniq()}`,
      type: "boolean",
    });

    const updated = await featureFlagDAO.updateMerged(flag.id, () => ({
      description: "Updated",
      segments: [segment.id],
      variants: [
        { key: "control", name: "Control", value: false, weight: 100 },
      ],
    }));
    expect(updated!.description).toBe("Updated");
    expect(updated!.segments).toEqual([segment.id]);
    expect(updated!.variants[0]?.key).toBe("control");

    await featureFlagDAO.delete(flag.id, [other.id]);
    expect(await featureFlagDAO.findById(flag.id)).toBeDefined();
    await featureFlagDAO.delete(flag.id, [project.id]);
    expect(await featureFlagDAO.findById(flag.id)).toBeUndefined();
  });
});

describe("source-map token branches", () => {
  it("finds by hash and records use at most once a minute", async () => {
    const project = await makeProject();
    const app = await makeApp(project.id);
    // The app is created with a token; rotating mints the raw value.
    const created = await sourceMapTokenDAO.rotateForApp(app.id, "admin");
    const hash = new Bun.CryptoHasher("sha256")
      .update(created.token)
      .digest("hex");
    const found = await sourceMapTokenDAO.findByHash(hash);
    expect(found?.appId).toBe(app.id);
    expect(found?.lastUsedAt).toBeNull();

    await sourceMapTokenDAO.touchLastUsed(created.id);
    const used = (await sourceMapTokenDAO.findByHash(hash))?.lastUsedAt;
    expect(used).toBeString();
    await sourceMapTokenDAO.touchLastUsed(created.id);
    expect((await sourceMapTokenDAO.findByHash(hash))?.lastUsedAt).toBe(used);

    // Rotation resets the use.
    await sourceMapTokenDAO.rotateForApp(app.id, "admin");
    expect((await sourceMapTokenDAO.findByApp(app.id))?.lastUsedAt).toBeNull();
  });
});
