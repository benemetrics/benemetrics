/**
 * DAO branch coverage that is hard to reach through the HTTP surface:
 * segment updates and pagination, flag list filters and scoped deletes,
 * and source-map token use tracking.
 */
import { describe, it, expect } from "bun:test";
import { projectDAO } from "db/dao/projects";
import { appDAO, appSdkDAO } from "db/dao/apps";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { uniq } from "./test-helpers";

async function makeProject() {
  return projectDAO.create({ name: `Cov-${uniq()}` });
}

async function makeApp(projectId: string) {
  return appDAO.create({
    projectId,
    name: `Cov App ${uniq()}`,
    platform: "frontend",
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

    const merged = await segmentDAO.update(segment.id, project.id, {
      name: "merged",
    });
    expect(merged?.name).toBe("merged");
    // Empty patch returns the current row untouched.
    expect((await segmentDAO.update(segment.id, project.id, {}))?.name).toBe(
      "merged",
    );

    // Missing rows, and rows of another project, are not found.
    expect(
      await segmentDAO.update(crypto.randomUUID(), project.id, {
        name: "nope",
      }),
    ).toBeUndefined();
    const other = await makeProject();
    expect(
      await segmentDAO.update(segment.id, other.id, { name: "nope" }),
    ).toBeUndefined();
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

    expect(await segmentDAO.list({ projectId: project.id })).toHaveLength(3);
  });
});

describe("featureFlagDAO branches", () => {
  it("lists with filters", async () => {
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
    expect((await featureFlagDAO.list({ projectId: project.id })).length).toBe(
      3,
    );
    expect(
      await featureFlagDAO.list({
        projectId: project.id,
        cursor: ["1970-01-01T00:00:00Z", crypto.randomUUID()],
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

    // Another project's id finds nothing to update.
    expect(
      await featureFlagDAO.updateMerged(flag.id, other.id, () => ({
        description: "Nope",
      })),
    ).toBeUndefined();
    const updated = await featureFlagDAO.updateMerged(
      flag.id,
      project.id,
      () => ({
        description: "Updated",
        segments: [segment.id],
        variants: [
          { key: "control", name: "Control", value: false, weight: 100 },
        ],
      }),
    );
    expect(updated!.description).toBe("Updated");
    expect(updated!.segments).toEqual([segment.id]);
    expect(updated!.variants[0]?.key).toBe("control");

    await featureFlagDAO.delete(flag.id, other.id);
    expect(await featureFlagDAO.findById(flag.id, project.id)).toBeDefined();
    expect(await featureFlagDAO.findById(flag.id, other.id)).toBeUndefined();
    await featureFlagDAO.delete(flag.id, project.id);
    expect(await featureFlagDAO.findById(flag.id, project.id)).toBeUndefined();
  });
});

describe("source-map token branches", () => {
  it("finds by hash and records use at most once a minute", async () => {
    const project = await makeProject();
    const app = await makeApp(project.id);
    const created = await appSdkDAO.rotateToken(app.id);
    const hash = Bun.SHA256.hash(created!.token, "hex");
    expect(await appSdkDAO.findByTokenHash(hash)).toEqual({ appId: app.id });
    expect((await appSdkDAO.findToken(app.id))?.lastUsedAt).toBeNull();

    await appSdkDAO.touchLastUsed(app.id);
    const used = (await appSdkDAO.findToken(app.id))?.lastUsedAt;
    expect(used).toBeString();
    await appSdkDAO.touchLastUsed(app.id);
    expect((await appSdkDAO.findToken(app.id))?.lastUsedAt).toBe(used);

    await appSdkDAO.rotateToken(app.id);
    expect((await appSdkDAO.findToken(app.id))?.lastUsedAt).toBeNull();
  });
});
