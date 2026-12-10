import { describe, expect, it } from "bun:test";
import { projectDAO } from "db/dao/projects";
import { featureFlagDAO, InvalidSegmentError } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { requiredRow } from "db/utils";
import { db } from "db";
import { featureFlags, segments } from "db/schema/feature-flags";
import { eq } from "drizzle-orm";

// Creates in an existing project, which always return the row.
const createFlag = (...args: Parameters<typeof featureFlagDAO.create>) =>
  featureFlagDAO.create(...args).then(requiredRow);
const createSegment = (...args: Parameters<typeof segmentDAO.create>) =>
  segmentDAO.create(...args).then(requiredRow);

const uniq = () => crypto.randomUUID().slice(0, 8);
const projectId = async () => (await projectDAO.create({ name: "p" })).id;

describe("flag keys", () => {
  it("rejects a foreign segment without creating a flag or variants", async () => {
    const project = await projectId();
    const other = await projectId();
    const foreign = await createSegment({ projectId: other, name: "foreign", rules: [] });
    const key = `invalid-${uniq()}`;
    await expect(featureFlagDAO.create({
      projectId: project, key, type: "boolean", segments: [foreign.id],
      variants: [{ key: "a", name: "A", value: true, weight: 100 }],
    })).rejects.toBeInstanceOf(InvalidSegmentError);
    expect(await featureFlagDAO.findByKeyForScope(key, project)).toBeUndefined();
  });

  it("returns each requested segment once in its original order", async () => {
    const project = await projectId();
    const a = await createSegment({ projectId: project, name: "a", rules: [] });
    const b = await createSegment({ projectId: project, name: "b", rules: [] });
    const flag = await createFlag({ projectId: project, key: `ordered-${uniq()}`, type: "boolean", segments: [b.id, a.id, b.id] });
    expect(flag.segments).toEqual([b.id, a.id]);
  });

  it("keeps a key unique within a project, and free across projects", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const flag = (projectId: string) =>
      createFlag({ projectId, key: "shared", type: "boolean" });
    await flag(project);
    expect((await flag(other)).projectId).toBe(other);
    await expect(flag(project)).rejects.toThrow();
  });
});

describe("flag segments join table", () => {
  it("preserves the order the caller supplied", async () => {
    const project = await projectId();
    const first = await createSegment({
      projectId: project,
      name: `seg-a-${uniq()}`,
      description: "",
      rules: [],
    });
    const second = await createSegment({
      projectId: project,
      name: `seg-b-${uniq()}`,
      description: "",
      rules: [],
    });

    const flag = await createFlag({
      projectId: project,
      key: `ordered-${uniq()}`,
      type: "boolean",
      segments: [second.id, first.id],
    });

    expect(flag.segments).toEqual([second.id, first.id]);
  });

  it("detaches a deleted segment and leaves no audience", async () => {
    const project = await projectId();
    const only = await createSegment({
      projectId: project,
      name: `only-${uniq()}`,
      description: "",
      rules: [],
    });
    const flag = await createFlag({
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
    const segment = await createSegment({
      projectId: project,
      name: `touch-${uniq()}`,
      rules: [],
    });
    const flag = await createFlag({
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
    const segment = await createSegment({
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
      await createSegment({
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
      createFlag({ projectId, key, type });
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
          await createFlag({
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
    const flag = await createFlag({
      projectId: first,
      key: "scoped",
      type: "boolean",
    });
    const other = await createFlag({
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
    const segment = await createSegment({
      projectId: project,
      name: `cov-seg-${uniq()}`,
      description: "",
      rules: [],
    });
    const flag = await createFlag({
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

describe("a deleted project's flags and segments", () => {
  it("adds none to a project already deleted", async () => {
    const project = await projectId();
    await projectDAO.delete(project);
    expect(
      await featureFlagDAO.create({ projectId: project, key: "late", type: "boolean" }),
    ).toBeUndefined();
    expect(
      await segmentDAO.create({ projectId: project, name: "late", rules: [] }),
    ).toBeUndefined();
    expect(await db.$count(featureFlags, eq(featureFlags.projectId, project))).toBe(0);
    expect(await db.$count(segments, eq(segments.projectId, project))).toBe(0);
  });

  it("serves none from the delete on, and deletes them 200 at a time", async () => {
    const project = await projectId();
    await db.insert(featureFlags).values(
      Array.from({ length: 201 }, (_, i) => ({
        projectId: project,
        key: `f${i}`,
        type: "boolean",
      })),
    );
    await createSegment({ projectId: project, name: "s", rules: [] });
    const live = await featureFlagDAO.configVersion(project);

    // A live project's are never taken.
    expect(await featureFlagDAO.deleteByProject(project)).toEqual([]);
    expect(await segmentDAO.deleteByProject(project)).toEqual([]);

    await projectDAO.delete(project);
    expect(await featureFlagDAO.listForScope(project)).toEqual([]);
    expect(await featureFlagDAO.findByKeyForScope("f0", project)).toBeUndefined();
    expect(await segmentDAO.listForScope(project)).toEqual([]);
    // The ETag moves to the empty digest, as no flag serves.
    expect(await featureFlagDAO.configVersion(project)).not.toBe(live);
    expect(await featureFlagDAO.configVersion(project)).toBe(
      `"${new Bun.CryptoHasher("md5").update("").digest("hex")}"`,
    );

    expect(await featureFlagDAO.deleteByProject(project)).toHaveLength(200);
    expect(await featureFlagDAO.deleteByProject(project)).toHaveLength(1);
    expect(await featureFlagDAO.deleteByProject(project)).toEqual([]);
    expect(await segmentDAO.deleteByProject(project)).toHaveLength(1);
    expect(await segmentDAO.deleteByProject(project)).toEqual([]);
    expect(await db.$count(featureFlags, eq(featureFlags.projectId, project))).toBe(0);
  });
});
