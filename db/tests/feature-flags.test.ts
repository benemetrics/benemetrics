import { describe, expect, it, spyOn } from "bun:test";
import type { FeatureFlagType, TargetingRule } from "shared/feature-flags";
import { projectDAO } from "db/dao/projects";
import { featureFlagDAO, FlagInputError } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { requiredRow } from "db/utils";
import { db } from "db";
import { featureFlags, flagSegments, segments } from "db/schema/feature-flags";
import { eq } from "drizzle-orm";

// Creates in an existing project, which always return the row.
const createFlag = (...args: Parameters<typeof featureFlagDAO.create>) =>
  featureFlagDAO.create(...args).then(requiredRow);
const createSegment = (...args: Parameters<typeof segmentDAO.create>) =>
  segmentDAO.create(...args).then(requiredRow);

const uniq = () => crypto.randomUUID().slice(0, 8);
const projectId = async () => (await projectDAO.create({ name: "p" })).id;
const etagOf = async (project: string) =>
  requiredRow(await featureFlagDAO.servingConfig(project)).etag;

describe("flag create", () => {
  it("rejects a foreign segment without creating a flag or variants", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const foreign = await createSegment({ projectId: other, name: "foreign" });
    await expect(
      featureFlagDAO.create({
        projectId: project,
        key: `invalid-${uniq()}`,
        type: "boolean",
        segments: [foreign.id],
        variants: [{ key: "a", name: "A", value: true, weight: 100 }],
      }),
    ).rejects.toBeInstanceOf(FlagInputError);
    expect(
      await db.$count(featureFlags, eq(featureFlags.projectId, project)),
    ).toBe(0);
  });

  it("links each requested segment once, in the order supplied", async () => {
    const project = await projectId();
    const a = await createSegment({ projectId: project, name: "a" });
    const b = await createSegment({ projectId: project, name: "b" });
    const flag = await createFlag({
      projectId: project,
      key: `ordered-${uniq()}`,
      type: "boolean",
      segments: [b.id, a.id, b.id],
    });
    expect(flag.segments).toEqual([b.id, a.id]);
    expect(
      (await featureFlagDAO.findById(flag.id, project))?.segments,
    ).toEqual([b.id, a.id]);
  });

  it("returns the flag as stored, variants and rules included", async () => {
    const project = await projectId();
    const rule = { attribute: "user.plan", operator: "equals" as const, value: 1 };
    const segment = await createSegment({
      projectId: project,
      name: "rules",
      rules: [rule],
    });
    expect(segment.rules).toEqual([rule]);
    const flag = await createFlag({
      projectId: project,
      key: `stored-${uniq()}`,
      type: "json",
      value: "{}",
      variants: [
        { key: "on", name: "On", value: { a: true }, weight: 12.5 },
        { key: "off", name: "Off", value: false, weight: 0 },
      ],
    });
    expect(flag).toEqual(
      requiredRow(await featureFlagDAO.findById(flag.id, project)),
    );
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
  it("detaches a deleted segment, moving the flag's version, once", async () => {
    const project = await projectId();
    const only = await createSegment({ projectId: project, name: "only" });
    const flag = await createFlag({
      projectId: project,
      key: `detach-${uniq()}`,
      type: "boolean",
      segments: [only.id],
    });

    const version = await etagOf(project);
    // Another project's id deletes nothing.
    expect(await segmentDAO.delete(only.id, crypto.randomUUID())).toBe(false);
    expect(await etagOf(project)).toBe(version);
    expect(await segmentDAO.delete(only.id, project)).toBe(true);
    const after = requiredRow(await featureFlagDAO.findById(flag.id, project));
    expect(after.segments).toEqual([]);
    // Its audience changed, so its version moved and SDKs refetch.
    expect(after.updatedAt > flag.updatedAt).toBe(true);
    expect(await etagOf(project)).not.toBe(version);
    // Already gone: nothing deleted, so the route publishes no change.
    expect(await segmentDAO.delete(only.id, project)).toBe(false);
  });

  it("bumps linked flags only when the audience changes", async () => {
    const project = await projectId();
    const segment = await createSegment({ projectId: project, name: "touch" });
    const flag = await createFlag({
      projectId: project,
      key: `touch-${uniq()}`,
      type: "boolean",
      segments: [segment.id],
    });
    const updatedAt = async () =>
      requiredRow(await featureFlagDAO.findById(flag.id, project)).updatedAt;

    await segmentDAO.update(segment.id, project, {
      name: "renamed",
      description: "d",
    });
    expect(await updatedAt()).toBe(flag.updatedAt);

    await segmentDAO.update(segment.id, project, { match: "any" });
    expect(await updatedAt()).not.toBe(flag.updatedAt);
  });
});

describe("segmentDAO", () => {
  it("replaces the rules by position, keeping the rest of the segment", async () => {
    const project = await projectId();
    const rule = (value: unknown) => ({
      attribute: "user.plan",
      operator: "equals" as const,
      value,
    });
    const segment = await createSegment({
      projectId: project,
      name: "rules",
      match: "any",
      rules: [rule("a"), rule("b"), rule("c")],
    });
    const patch = async (fields: Parameters<typeof segmentDAO.update>[2]) => {
      const updated = requiredRow(
        await segmentDAO.update(segment.id, project, fields),
      );
      // What it returns is what is stored (the project's only segment).
      const [stored] = await segmentDAO.list({ projectId: project });
      expect(stored).toMatchObject(updated);
      return updated;
    };

    expect(await patch({ rules: [rule(1), rule(true)] })).toMatchObject({
      name: "rules",
      match: "any",
      rules: [rule(1), rule(true)],
    });
    expect(
      await patch({ rules: [rule(null), rule("y"), rule(["z"]), rule("w")] }),
    ).toMatchObject({
      rules: [rule(null), rule("y"), rule(["z"]), rule("w")],
    });
    expect(await patch({ name: "renamed" })).toMatchObject({
      name: "renamed",
      rules: [rule(null), rule("y"), rule(["z"]), rule("w")],
    });
    expect(await patch({ rules: [] })).toMatchObject({ rules: [] });
  });

  it("never merges two rule lists written at once", async () => {
    const project = await projectId();
    const rule = (value: string) => ({
      attribute: "user.plan",
      operator: "equals" as const,
      value,
    });
    const segment = await createSegment({
      projectId: project,
      name: "raced",
      rules: [rule("a"), rule("b"), rule("c")],
    });

    // Hold the segment row, so both writes start from the same snapshot
    // and wait on it. Under read committed the shorter list would keep the
    // longer one's tail.
    let release = () => {};
    let held = () => {};
    const holding = new Promise<void>((resolve) => (held = resolve));
    const proceed = new Promise<void>((resolve) => (release = resolve));
    const hold = db.transaction(async (tx) => {
      await tx
        .update(segments)
        .set({ description: "held" })
        .where(eq(segments.id, segment.id));
      held();
      await proceed;
    });
    await holding;
    // The longer list queues on the row lock first, so it commits first, and
    // the shorter write's delete cannot see the tail the longer one inserted.
    const lists: TargetingRule[][] = [
      [rule("p"), rule("q"), rule("r"), rule("s")],
      [rule("x")],
    ];
    const writes = [];
    for (const rules of lists) {
      writes.push(segmentDAO.update(segment.id, project, { rules }));
      await Bun.sleep(30);
    }
    release();
    await hold;
    await Promise.all(writes);

    const [stored] = await segmentDAO.list({ projectId: project });
    expect(lists).toContainEqual(requiredRow(stored).rules);
  });

  it("updates a segment, keeps it on an empty patch, and finds no missing or foreign one", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const segment = await createSegment({ projectId: project, name: "before" });

    expect(
      (await segmentDAO.update(segment.id, project, { name: "merged" }))?.name,
    ).toBe("merged");
    expect((await segmentDAO.update(segment.id, project, {}))?.name).toBe(
      "merged",
    );
    expect(
      await segmentDAO.update(crypto.randomUUID(), project, { name: "nope" }),
    ).toBeUndefined();
    expect(
      await segmentDAO.update(segment.id, other, { name: "nope" }),
    ).toBeUndefined();
  });

  it("lists a project's segments a page at a time, with how many flags target each", async () => {
    const project = await projectId();
    const used = await createSegment({ projectId: project, name: "used" });
    const unused = await createSegment({ projectId: project, name: "unused" });
    await createSegment({ projectId: project, name: "third" });
    for (const key of ["a", "b"])
      await createFlag({
        projectId: project,
        key: `${key}-${uniq()}`,
        type: "boolean",
        segments: [used.id],
      });

    const first = await segmentDAO.list({ projectId: project, limit: 1 });
    expect(first).toHaveLength(1);
    const next = await segmentDAO.list({
      projectId: project,
      limit: 1,
      cursor: first[0]!.id,
    });
    expect(next[0]?.id).not.toBe(first[0]!.id);
    const listed = await segmentDAO.list({ projectId: project });
    expect(listed).toHaveLength(3);
    expect(
      Object.fromEntries(listed.map((row) => [row.id, row.flagCount])),
    ).toMatchObject({ [used.id]: 2, [unused.id]: 0 });
  });

  it("pages the flags using a segment, within the project", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const group = await createSegment({ projectId: project, name: "audience" });
    const using = [];
    for (const key of ["first", "second"])
      using.push(
        await createFlag({
          projectId: project,
          key: `${key}-${uniq()}`,
          type: "boolean",
          segments: [group.id],
        }),
      );
    await createFlag({
      projectId: project,
      key: `unrelated-${uniq()}`,
      type: "boolean",
    });

    const page = await segmentDAO.listFlags({
      projectId: project,
      segmentId: group.id,
      limit: 1,
    });
    const next = await segmentDAO.listFlags({
      projectId: project,
      segmentId: group.id,
      limit: 1,
      cursor: page[0]!.id,
    });
    expect([...page, ...next].map(({ id }) => id).sort()).toEqual(
      using.map(({ id }) => id).sort(),
    );
    expect(
      await segmentDAO.listFlags({ projectId: other, segmentId: group.id }),
    ).toEqual([]);
  });

  it("loads a flag's segments with their rules, within the project", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const rule = {
      attribute: "user.country",
      operator: "equals" as const,
      value: "PT",
    };
    await createSegment({ projectId: project, name: "first", rules: [rule] });
    const attached = await createSegment({
      projectId: project,
      name: "second",
      rules: [rule],
    });
    const flag = await createFlag({
      projectId: project,
      key: `audience-${uniq()}`,
      type: "boolean",
      segments: [attached.id],
    });

    expect(await segmentDAO.listForFlag(flag.id, project)).toMatchObject([
      { id: attached.id, name: "second", rules: [rule] },
    ]);
    expect(await segmentDAO.listForFlag(flag.id, other)).toEqual([]);
  });
});

describe("featureFlagDAO", () => {
  it("filters a project's flags by status, type, and key or description", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const flag = (projectId: string, key: string, type: FeatureFlagType = "boolean") =>
      createFlag({ projectId, key, type });
    const match = await flag(project, "cov-a");
    await flag(project, "cov-b", "string");
    await flag(project, "other");
    await flag(other, "cov-a");
    const described = await createFlag({
      projectId: project,
      key: "unnamed",
      description: "New COV- page",
      type: "boolean",
    });

    expect(
      (
        await featureFlagDAO.list({
          projectId: project,
          status: "draft",
          type: "boolean",
          search: "COV-",
        })
      )
        .map(({ id }) => id)
        .sort(),
    ).toEqual([match.id, described.id].sort());
    expect(await featureFlagDAO.list({ projectId: project })).toHaveLength(4);
    expect(
      await featureFlagDAO.list({
        projectId: project,
        cursor: "00000000-0000-0000-0000-000000000000",
      }),
    ).toEqual([]);
    expect(await featureFlagDAO.countByStatus(project)).toEqual([
      { status: "draft", count: 4 },
    ]);
  });

  it("pages flags newest first by id, unmoved by edits", async () => {
    const project = await projectId();
    const ids = [];
    for (const key of ["old", "mid", "new"])
      ids.unshift(
        (await createFlag({ projectId: project, key, type: "boolean" })).id,
      );
    // Editing the oldest flag does not bring it to the top.
    await featureFlagDAO.update(requiredRow(ids[2]), project, {
      type: "boolean",
      description: "edited",
    });

    const seen = [];
    let cursor: string | undefined;
    for (let page = 0; page < 3; page += 1) {
      const rows = await featureFlagDAO.list({
        projectId: project,
        limit: 1,
        cursor,
      });
      seen.push(...rows.map(({ id }) => id));
      cursor = rows.at(-1)?.id;
    }
    expect(seen).toEqual(ids);
  });

  it("finds flags and serves the config only within their project", async () => {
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

    expect((await featureFlagDAO.findById(flag.id, second))).toBeUndefined();
    expect(
      (await featureFlagDAO.findByIds([flag.id, other.id], first)).map(
        ({ id }) => id,
      ),
    ).toEqual([flag.id]);
    const config = requiredRow(await featureFlagDAO.servingConfig(first));
    expect(config.flags.map(({ id }) => id)).toEqual([flag.id]);
    expect(config.etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(
      await featureFlagDAO.servingConfig(crypto.randomUUID()),
    ).toBeUndefined();
  });

  it("merges a promote within the project", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const flag = await createFlag({
      projectId: project,
      key: "promote",
      type: "boolean",
    });

    // Another project's id finds nothing to update.
    expect(
      await featureFlagDAO.updateMerged(flag.id, other, () => ({
        description: "Nope",
      })),
    ).toBeUndefined();
    expect(
      await featureFlagDAO.updateMerged(flag.id, project, (current) => ({
        description: `${current.key} promoted`,
      })),
    ).toMatchObject({ description: "promote promoted" });
  });

  it("loses none of ten concurrent patches that each build on the flag they read", async () => {
    const project = await projectId();
    const flag = await createFlag({ projectId: project, key: "counter", type: "string", value: "0" });
    await Promise.all(
      Array.from({ length: 10 }, () =>
        featureFlagDAO.updateMerged(flag.id, project, (current) => ({
          value: String(Number(current.value) + 1),
        })),
      ),
    );
    expect(await featureFlagDAO.findById(flag.id, project)).toMatchObject({ value: "10" });
  });

  it("changes the status within the project, never out of archived, and deletes only drafts", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const segment = await createSegment({ projectId: project, name: "s" });
    const flag = await createFlag({
      projectId: project,
      key: "status",
      type: "boolean",
      segments: [segment.id],
      variants: [{ key: "on", name: "On", value: true, weight: 50 }],
    });

    expect(
      await featureFlagDAO.setStatus(flag.id, other, "active"),
    ).toBeUndefined();
    const active = requiredRow(
      (await featureFlagDAO.setStatus(flag.id, project, "active"))?.flag ??
        undefined,
    );
    expect(active).toEqual({
      ...flag,
      status: "active",
      updatedAt: active.updatedAt,
    });
    expect(active.updatedAt > flag.updatedAt).toBe(true);

    expect(await featureFlagDAO.delete(flag.id, other)).toBeUndefined();
    expect(await featureFlagDAO.delete(flag.id, project)).toEqual({
      status: "active",
      deleted: false,
    });

    await featureFlagDAO.setStatus(flag.id, project, "archived");
    // Archived is final: nothing changes, and archiving again is allowed.
    expect(await featureFlagDAO.setStatus(flag.id, project, "draft")).toEqual({
      flag: null,
    });
    expect(
      (await featureFlagDAO.setStatus(flag.id, project, "archived"))?.flag
        ?.status,
    ).toBe("archived");

    const draft = await createFlag({
      projectId: project,
      key: "draft",
      type: "boolean",
    });
    expect(await featureFlagDAO.delete(draft.id, project)).toEqual({
      status: "draft",
      deleted: true,
    });
    expect(await featureFlagDAO.findById(draft.id, project)).toBeUndefined();
  });
});

describe("featureFlagDAO.update", () => {
  it("replaces the given fields, segments and variants, and keeps the rest", async () => {
    const project = await projectId();
    const [a, b, c] = [
      await createSegment({ projectId: project, name: "a" }),
      await createSegment({ projectId: project, name: "b" }),
      await createSegment({ projectId: project, name: "c" }),
    ];
    const x = { key: "x", name: "X", value: true, weight: 50 };
    const y = { key: "y", name: "Y", value: false, weight: 50 };
    const flag = await createFlag({
      projectId: project,
      key: "patched",
      type: "boolean",
      description: "kept",
      segments: [a.id, b.id],
      variants: [x, y],
    });
    const patch = async (
      fields: Omit<Parameters<typeof featureFlagDAO.update>[2], "type">,
    ) => {
      const updated = requiredRow(
        await featureFlagDAO.update(flag.id, project, {
          type: "boolean",
          ...fields,
        }),
      );
      // What it returns is what is stored.
      expect(updated).toEqual(
        requiredRow(await featureFlagDAO.findById(flag.id, project)),
      );
      return updated;
    };

    const relinked = await patch({ segments: [c.id, b.id, c.id] });
    expect(relinked).toMatchObject({
      description: "kept",
      segments: [c.id, b.id],
      variants: [x, y],
    });
    expect(relinked.updatedAt > flag.updatedAt).toBe(true);

    expect(
      await patch({
        variants: [{ ...y, weight: 12.5 }, { key: "z", name: "Z", value: true, weight: 0 }],
      }),
    ).toMatchObject({
      segments: [c.id, b.id],
      variants: [
        { ...y, weight: 12.5 },
        { key: "z", name: "Z", value: true, weight: 0 },
      ],
    });

    expect(
      await patch({ description: "new", value: "true", primaryMetric: "signup" }),
    ).toMatchObject({
      description: "new",
      value: "true",
      primaryMetric: "signup",
      segments: [c.id, b.id],
    });

    expect(await patch({ segments: [], variants: [] })).toMatchObject({
      segments: [],
      variants: [],
    });
  });

  it("refuses another type or a foreign segment, storing nothing, and finds no flag of another project", async () => {
    const [project, other] = [await projectId(), await projectId()];
    const foreign = await createSegment({ projectId: other, name: "foreign" });
    const flag = await createFlag({
      projectId: project,
      key: "guarded",
      type: "boolean",
    });

    await expect(
      featureFlagDAO.update(flag.id, project, {
        type: "string",
        description: "x",
      }),
    ).rejects.toThrow("This flag's type is boolean");
    await expect(
      featureFlagDAO.update(flag.id, project, {
        type: "boolean",
        description: "x",
        segments: [foreign.id],
      }),
    ).rejects.toThrow(`Segment ${foreign.id} does not belong to this project`);
    expect(await featureFlagDAO.findById(flag.id, project)).toEqual(flag);
    expect(
      await featureFlagDAO.update(flag.id, other, {
        type: "boolean",
        description: "x",
      }),
    ).toBeUndefined();
  });

  it("never merges two segment lists written at once", async () => {
    const project = await projectId();
    const [a, b, c] = [
      await createSegment({ projectId: project, name: "a" }),
      await createSegment({ projectId: project, name: "b" }),
      await createSegment({ projectId: project, name: "c" }),
    ];
    const flag = await createFlag({
      projectId: project,
      key: "raced",
      type: "boolean",
      segments: [a.id],
    });

    // Hold the flag row, so both writes start from the same snapshot and
    // wait on it. Under read committed the second would miss the first's
    // links and leave both b and c.
    let release = () => {};
    let held = () => {};
    const holding = new Promise<void>((resolve) => (held = resolve));
    const proceed = new Promise<void>((resolve) => (release = resolve));
    const hold = db.transaction(async (tx) => {
      await tx
        .update(featureFlags)
        .set({ description: "held" })
        .where(eq(featureFlags.id, flag.id));
      held();
      await proceed;
    });
    await holding;
    const writes = [b, c].map((segment) =>
      featureFlagDAO.update(flag.id, project, {
        type: "boolean",
        segments: [segment.id],
      }),
    );
    await Bun.sleep(50);
    release();
    await hold;
    await Promise.all(writes);

    const { segments: linked } = requiredRow(
      await featureFlagDAO.findById(flag.id, project),
    );
    expect([[b.id], [c.id]]).toContainEqual(linked);
  });
});

describe("a deleted project's flags and segments", () => {
  it("adds none to a project already deleted", async () => {
    const project = await projectId();
    await projectDAO.delete(project);
    expect(
      await featureFlagDAO.create({
        projectId: project,
        key: "late",
        type: "boolean",
      }),
    ).toBeUndefined();
    expect(
      await segmentDAO.create({ projectId: project, name: "late" }),
    ).toBeUndefined();
    expect(
      await db.$count(featureFlags, eq(featureFlags.projectId, project)),
    ).toBe(0);
    expect(await db.$count(segments, eq(segments.projectId, project))).toBe(0);
  });

  it("serves none from the delete on, and deletes them 200 at a time", async () => {
    const project = await projectId();
    await db.insert(featureFlags).values(
      Array.from({ length: 201 }, (_, i) => ({
        projectId: project,
        key: `f${i}`,
        type: "boolean" as const,
      })),
    );
    await createSegment({ projectId: project, name: "s" });

    // A live project's are never taken.
    expect(await featureFlagDAO.deleteByProject(project)).toEqual([]);
    expect(await segmentDAO.deleteByProject(project)).toEqual([]);

    await projectDAO.delete(project);
    expect(await featureFlagDAO.servingConfig(project)).toBeUndefined();

    expect(await featureFlagDAO.deleteByProject(project)).toHaveLength(200);
    expect(await featureFlagDAO.deleteByProject(project)).toHaveLength(1);
    expect(await featureFlagDAO.deleteByProject(project)).toEqual([]);
    expect(await segmentDAO.deleteByProject(project)).toHaveLength(1);
    expect(await segmentDAO.deleteByProject(project)).toEqual([]);
    expect(
      await db.$count(featureFlags, eq(featureFlags.projectId, project)),
    ).toBe(0);
  });
});

describe("reads capped at 200 rows", () => {
  it("returns at most 200 flags, segments and a flag's linked segments", async () => {
    const project = await projectId();
    const flagRows = await db
      .insert(featureFlags)
      .values(
        Array.from({ length: 201 }, (_, i) => ({
          projectId: project,
          key: `f${i}`,
          type: "boolean" as const,
        })),
      )
      .returning({ id: featureFlags.id });
    const flagId = requiredRow(flagRows[0]).id;
    const segmentRows = await db
      .insert(segments)
      .values(
        Array.from({ length: 201 }, (_, i) => ({
          projectId: project,
          name: `s${i}`,
        })),
      )
      .returning({ id: segments.id });
    await db.insert(flagSegments).values(
      segmentRows.map(({ id }, position) => ({
        flagId,
        segmentId: id,
        position,
      })),
    );

    expect(
      await featureFlagDAO.findByIds(
        flagRows.map(({ id }) => id),
        project,
      ),
    ).toHaveLength(200);
    expect(
      await segmentDAO.idsInProject(
        segmentRows.map(({ id }) => id),
        project,
      ),
    ).toHaveLength(200);
    expect(await segmentDAO.listForFlag(flagId, project)).toHaveLength(200);
  });
});

describe("flag measurement versions", () => {
  it("changes after variant or audience edits, but not a description edit", async () => {
    const project = await projectId();
    const segment = await createSegment({ projectId: project, name: "audience", rules: [] });
    const flag = await createFlag({ projectId: project, key: `version-${uniq()}`, type: "string", value: "a", segments: [segment.id], variants: [{ key: "arm", name: "Arm", value: "a", weight: 100 }] });
    const version = (row: unknown) => (row as { measurementVersion: string }).measurementVersion;
    const original = version(flag);
    expect(typeof original).toBe("string");
    const metadata = await featureFlagDAO.update(flag.id, project, { type: "string", description: "changed" });
    expect(version(metadata)).toBe(original);
    const unchanged = await featureFlagDAO.update(flag.id, project, { type: "string", description: "changed again", value: "a", primaryMetric: "conversion", segments: [segment.id], variants: [{ key: "arm", name: "Renamed", value: "a", weight: 100 }] });
    expect(version(unchanged)).toBe(original);
    const edited = await featureFlagDAO.update(flag.id, project, { type: "string", variants: [{ key: "arm", name: "Arm", value: "b", weight: 100 }] });
    expect(version(edited)).not.toBe(original);
    await segmentDAO.update(segment.id, project, { name: "renamed", match: "all", rules: [] });
    expect(version(await featureFlagDAO.findById(flag.id, project))).toBe(version(edited));
    await segmentDAO.update(segment.id, project, { match: "any" });
    expect(version(await featureFlagDAO.findById(flag.id, project))).not.toBe(version(edited));
  });
});

describe("featureFlagDAO.servingConfig", () => {
  for (const size of [0, 1, 200, 201, 401]) {
    it(`serves every one of ${size} flags and segments, in id order`, async () => {
      const project = await projectId();
      const flagRows =
        size === 0
          ? []
          : await db
              .insert(featureFlags)
              .values(
                Array.from({ length: size }, (_, index) => ({
                  projectId: project,
                  key: `flag-${index}`,
                  type: "boolean" as const,
                })),
              )
              .returning({ id: featureFlags.id });
      const segmentRows =
        size === 0
          ? []
          : await db
              .insert(segments)
              .values(
                Array.from({ length: size }, (_, index) => ({
                  projectId: project,
                  name: `segment-${index}`,
                })),
              )
              .returning({ id: segments.id });

      const config = requiredRow(await featureFlagDAO.servingConfig(project));
      expect(config.flags.map(({ id }) => id)).toEqual(
        flagRows.map(({ id }) => id).sort(),
      );
      expect(config.segments.map(({ id }) => id)).toEqual(
        segmentRows.map(({ id }) => id).sort(),
      );
    });
  }

  it("keeps each flag's segments and variants, and each segment's rules", async () => {
    const project = await projectId();
    const segment = await createSegment({
      projectId: project,
      name: "paid",
      rules: [{ attribute: "plan", operator: "equals", value: "paid" }],
    });
    const flag = await createFlag({
      projectId: project,
      key: "multi",
      type: "string",
      segments: [segment.id],
      variants: [
        { key: "a", name: "A", value: "a", weight: 60 },
        { key: "b", name: "B", value: "b", weight: 40 },
      ],
    });

    const config = requiredRow(await featureFlagDAO.servingConfig(project));
    expect(config.flags).toEqual([
      expect.objectContaining({
        id: flag.id,
        segments: [segment.id],
        variants: [
          { key: "a", name: "A", value: "a", weight: 60 },
          { key: "b", name: "B", value: "b", weight: 40 },
        ],
      }),
    ]);
    expect(config.segments).toEqual([
      {
        id: segment.id,
        match: segment.match,
        rules: [{ attribute: "plan", operator: "equals", value: "paid" }],
      },
    ]);
  });

  it("moves its ETag with a flag on any page, and only then", async () => {
    const project = await projectId();
    const rows = await db
      .insert(featureFlags)
      .values(
        Array.from({ length: 250 }, (_, index) => ({
          projectId: project,
          key: `flag-${index}`,
          type: "boolean" as const,
        })),
      )
      .returning({ id: featureFlags.id });
    const before = await etagOf(project);
    expect(await etagOf(project)).toBe(before);

    const last = requiredRow(rows.map(({ id }) => id).sort().at(-1));
    await db
      .update(featureFlags)
      .set({ status: "active" })
      .where(eq(featureFlags.id, last));
    expect(await etagOf(project)).not.toBe(before);
  });

  it("reads every page in one repeatable-read transaction", async () => {
    const project = await projectId();
    const transaction = spyOn(db, "transaction");
    try {
      await featureFlagDAO.servingConfig(project);
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(transaction.mock.calls[0]?.[1]).toEqual({
        isolationLevel: "repeatable read",
      });
    } finally {
      transaction.mockRestore();
    }
  });
});
