import { describe, expect, it } from "bun:test";
import { projectDAO } from "db/dao/projects";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";

const uniq = () => crypto.randomUUID().slice(0, 8);
const projectId = async () => (await projectDAO.create({ name: "p" })).id;

describe("flag keys", () => {
  it("keeps a key unique within a project, and free across projects", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const flag = (projectId: string) =>
      featureFlagDAO.create({ projectId, key: "shared", type: "boolean" });
    await flag(project);
    expect((await flag(other)).projectId).toBe(other);
    await expect(flag(project)).rejects.toThrow();
  });
});

describe("flag segments join table", () => {
  it("preserves the order the caller supplied", async () => {
    const project = await projectId();
    const first = await segmentDAO.create({
      projectId: project,
      name: `seg-a-${uniq()}`,
      description: "",
      rules: [],
    });
    const second = await segmentDAO.create({
      projectId: project,
      name: `seg-b-${uniq()}`,
      description: "",
      rules: [],
    });

    const flag = await featureFlagDAO.create({
      projectId: project,
      key: `ordered-${uniq()}`,
      type: "boolean",
      segments: [second.id, first.id],
    });

    expect(flag.segments).toEqual([second.id, first.id]);
  });

  it("detaches a deleted segment and leaves no audience", async () => {
    const project = await projectId();
    const only = await segmentDAO.create({
      projectId: project,
      name: `only-${uniq()}`,
      description: "",
      rules: [],
    });
    const flag = await featureFlagDAO.create({
      projectId: project,
      key: `detach-${uniq()}`,
      type: "boolean",
      segments: [only.id],
    });
    expect(flag.segments).toEqual([only.id]);

    const version = await featureFlagDAO.configVersion(project);
    await segmentDAO.delete(only.id, crypto.randomUUID());
    expect(await featureFlagDAO.configVersion(project)).toBe(version);
    await segmentDAO.delete(only.id, project);
    expect((await featureFlagDAO.findById(flag.id))!.segments).toEqual([]);
    // The OFREP ETag moves, so SDKs refetch the narrowed audience.
    expect(await featureFlagDAO.configVersion(project)).not.toBe(version);
  });

  it("bumps linked flags only when the audience changes", async () => {
    const project = await projectId();
    const segment = await segmentDAO.create({
      projectId: project,
      name: `touch-${uniq()}`,
      rules: [],
    });
    const flag = await featureFlagDAO.create({
      projectId: project,
      key: `touch-${uniq()}`,
      type: "boolean",
      segments: [segment.id],
    });

    await segmentDAO.update(segment.id, { name: "renamed", description: "d" });
    expect((await featureFlagDAO.findById(flag.id))!.updatedAt).toBe(
      flag.updatedAt,
    );

    await segmentDAO.update(segment.id, { match: "any" });
    expect((await featureFlagDAO.findById(flag.id))!.updatedAt).not.toBe(
      flag.updatedAt,
    );
  });
});

describe("segmentDAO", () => {
  it("updates a segment, keeps it on an empty patch, and ignores a missing one", async () => {
    const segment = await segmentDAO.create({
      projectId: await projectId(),
      name: `before-${uniq()}`,
      description: "",
      rules: [],
    });

    expect(
      (await segmentDAO.update(segment.id, { name: "merged" }))?.name,
    ).toBe("merged");
    expect((await segmentDAO.update(segment.id, {}))?.name).toBe("merged");
    expect(
      await segmentDAO.update(crypto.randomUUID(), { name: "nope" }),
    ).toBeUndefined();
    expect(await segmentDAO.findById(crypto.randomUUID())).toBeUndefined();
  });

  it("lists a project's segments a page at a time", async () => {
    const project = await projectId();
    for (let index = 0; index < 3; index += 1)
      await segmentDAO.create({
        projectId: project,
        name: `list-${index}-${uniq()}`,
        description: "",
        rules: [],
      });

    const first = await segmentDAO.list({ projectId: project, limit: 1 });
    expect(first).toHaveLength(1);
    const next = await segmentDAO.list({
      projectId: project,
      limit: 1,
      cursor: first[0]!.id,
    });
    expect(next[0]?.id).not.toBe(first[0]!.id);
    expect(await segmentDAO.list({ projectId: project })).toHaveLength(3);
  });
});

describe("featureFlagDAO", () => {
  it("filters a project's flags by status, type and key", async () => {
    const project = await projectId();
    const other = await projectId();
    const flag = (projectId: string, key: string, type = "boolean") =>
      featureFlagDAO.create({ projectId, key, type });
    const match = await flag(project, "cov-a");
    await flag(project, "cov-b", "string");
    await flag(project, "other");
    await flag(other, "cov-a");

    expect(
      (
        await featureFlagDAO.list({
          projectId: project,
          status: "draft",
          type: "boolean",
          search: "COV-",
        })
      ).map(({ id }) => id),
    ).toEqual([match.id]);
    expect(await featureFlagDAO.list({ projectId: project })).toHaveLength(3);
    expect(
      await featureFlagDAO.list({
        projectId: project,
        cursor: crypto.randomUUID(),
      }),
    ).toEqual([]);
  });

  it("pages flags newest-updated first", async () => {
    const project = await projectId();
    const ids = [];
    for (const day of ["01", "02", "03"])
      ids.unshift(
        (
          await featureFlagDAO.create({
            projectId: project,
            key: `page-${day}`,
            type: "boolean",
            updatedAt: `2025-01-${day}T00:00:00.000Z`,
          })
        ).id,
      );

    const seen = [];
    let cursor: string | undefined;
    for (let page = 0; page < 4; page += 1) {
      const rows = await featureFlagDAO.list({
        projectId: project,
        limit: 1,
        cursor,
      });
      seen.push(...rows.map(({ id }) => id));
      cursor = rows[0]?.id;
      if (!cursor) break;
    }
    expect(seen).toEqual(ids);
  });

  it("finds and lists flags only within their project", async () => {
    const [first, second] = [await projectId(), await projectId()];
    const flag = await featureFlagDAO.create({
      projectId: first,
      key: "scoped",
      type: "boolean",
    });
    const other = await featureFlagDAO.create({
      projectId: second,
      key: "scoped",
      type: "boolean",
    });

    expect((await featureFlagDAO.findByKeyForScope("scoped", first))?.id).toBe(
      flag.id,
    );
    expect(
      await featureFlagDAO.findByKeyForScope("scoped", crypto.randomUUID()),
    ).toBeUndefined();
    expect(
      (await featureFlagDAO.listForScope(first)).map(({ id }) => id),
    ).toEqual([flag.id]);
    expect(other.id).not.toBe(flag.id);
  });

  it("merges variants and segments, and deletes only within the project", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const segment = await segmentDAO.create({
      projectId: project,
      name: `cov-seg-${uniq()}`,
      description: "",
      rules: [],
    });
    const flag = await featureFlagDAO.create({
      projectId: project,
      key: "update",
      type: "boolean",
    });

    const updated = await featureFlagDAO.updateMerged(flag.id, () => ({
      description: "Updated",
      segments: [segment.id],
      variants: [
        { key: "control", name: "Control", value: false, weight: 100 },
      ],
    }));
    expect(updated).toMatchObject({
      description: "Updated",
      segments: [segment.id],
      variants: [{ key: "control" }],
    });
    expect(
      await featureFlagDAO.updateMerged(crypto.randomUUID(), () => ({})),
    ).toBeUndefined();

    await featureFlagDAO.delete(flag.id, other);
    expect(await featureFlagDAO.findById(flag.id)).toBeDefined();
    await featureFlagDAO.delete(flag.id, project);
    expect(await featureFlagDAO.findById(flag.id)).toBeUndefined();
  });
});
