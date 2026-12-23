import type { IssueStatus } from "shared/issues";
import { describe, expect, it } from "bun:test";
import { db } from "db";
import type { Platform } from "shared/apps";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { scopeDAO } from "db/dao/permissions/scope";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import { apps } from "db/schema/apps";
import { issues } from "db/schema/issues";
import { featureFlags } from "db/schema/feature-flags";
import { jobs as jobRows } from "db/schema/jobs";
import { projects, activeProjects } from "db/schema/project";
import { eq, sql } from "drizzle-orm";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { alertConnectionDAO } from "db/dao/alerts/connections";
import { requiredRow } from "db/utils";

// The admin rule's group, as the migration seeds it.
const admin = scopeDAO.page.bind(null, "nobody", ["admin"]);

const project = (name = "p") => projectDAO.create({ name });

const duplicate = (
  sourceId: string,
  overrides: { name?: string; description?: string } = {},
) => projectDAO.duplicate(sourceId, overrides);

// The jobs queued for a project, by name.
const queuedFor = (projectId: string) =>
  db
    .select({
      name: jobRows.name,
      payload: jobRows.payload,
      delayed: sql<boolean>`${jobRows.runAfter} > now() + interval '59 minutes'`,
    })
    .from(jobRows)
    .where(sql`${jobRows.payload}->>'projectId' = ${projectId}`)
    .orderBy(jobRows.name);

const appOf = async (projectId: string, platform: Platform = "service") =>
  (await appDAO.create({ projectId, name: "a", platform }))!;

const openIssues = (appId: string, count: number, status: IssueStatus = "unresolved") =>
  db.insert(issues).values(
    Array.from({ length: count }, () => ({
      appId,
      fingerprint: crypto.randomUUID(),
      lastSeen: new Date().toISOString(),
      status,
    })),
  );

describe("projectDAO", () => {
  it("hides an inactive project from the view while retaining its row for cleanup", async () => {
    const { id } = await project("view visibility");
    await appOf(id);
    expect(await db.$count(activeProjects, eq(activeProjects.id, id))).toBe(1);
    await projectDAO.delete(id);
    expect(await db.$count(activeProjects, eq(activeProjects.id, id))).toBe(0);
    expect(await db.$count(projects, eq(projects.id, id))).toBe(1);
    expect(await projectDAO.findById(id)).toBeUndefined();
    expect(await appDAO.create({ projectId: id, name: "late", platform: "service" })).toBeUndefined();
  });
  it("creates a project the admin rule reaches", async () => {
    const created = await project("Shop");
    expect(created).toMatchObject({ name: "Shop", description: "" });
    expect(await projectDAO.findById(created.id)).toEqual({
      ...created,
      appCount: 0,
      openIssues: 0,
      flags: 0,
    });
    expect(await scopeDAO.check("nobody", ["admin"], created.id)).toEqual({
      writable: true,
    });
  });

  it("lists the scope newest first, a page at a time", async () => {
    const ids = [
      (await project()).id,
      (await project()).id,
      (await project()).id,
    ];
    const first = await projectDAO.list(admin({ limit: 2 }));
    expect(first.map(({ id }) => id)).toEqual(ids.toReversed().slice(0, 2));
    expect(first[0]!.canWrite).toBe(true);
    const second = await projectDAO.list(
      admin({ limit: 2, cursor: first[1]!.id }),
    );
    expect(second[0]!.id).toBe(ids[0]!);
    expect(await projectDAO.list(scopeDAO.page("nobody", [], {}))).toEqual([]);
  });

  it("updates a project, or nothing once it is gone", async () => {
    const { id } = await project("old");
    expect(await projectDAO.update(id, { description: "new" })).toMatchObject({
      name: "old",
      description: "new",
    });
    expect(
      await projectDAO.update(crypto.randomUUID(), { name: "x" }),
    ).toBeUndefined();
    // Drizzle throws before any query; the route maps it to 400.
    expect(() => projectDAO.update(id, {})).toThrow("No values to set");
  });

  it("duplicates a project with its job, keeping a default name within 200 characters", async () => {
    const source = await projectDAO.create({
      name: "x".repeat(200),
      description: "kept",
    });
    const copy = (await duplicate(source.id))!;
    expect(copy).toMatchObject({
      name: `${"x".repeat(193)} (copy)`,
      description: "kept",
    });
    expect(copy.id > source.id).toBe(true);
    expect(await scopeDAO.check("nobody", ["admin"], copy.id)).toBeDefined();
    expect(await queuedFor(copy.id)).toEqual([
      {
        name: "project.duplicate",
        payload: { sourceId: source.id, projectId: copy.id },
        delayed: false,
      },
    ]);
    expect(
      await duplicate(source.id, { name: "named", description: "" }),
    ).toMatchObject({ name: "named", description: "" });
    // No source, no copy and no job.
    const before = await db.$count(jobRows);
    expect(await duplicate(crypto.randomUUID())).toBeUndefined();
    expect(await db.$count(jobRows)).toBe(before);
  });

  it("copies the source's apps a page at a time, each page with the cursor", async () => {
    const source = await project();
    await db.insert(apps).values(
      Array.from({ length: 450 }, (_, i) => ({
        projectId: source.id,
        name: `a${String(i).padStart(3, "0")}`,
        platform: "service" as const,
      })),
    );
    const copy = (await duplicate(source.id))!;
    // The job's row, as a claim hands it to the job.
    const claim = () =>
      db
        .select({
          id: jobRows.id,
          attempts: jobRows.attempts,
          cursor: jobRows.cursor,
        })
        .from(jobRows)
        .where(sql`${jobRows.payload}->>'projectId' = ${copy.id}`)
        .then(([row]) => row!);
    const copied = () =>
      db
        .select({ id: apps.id, name: apps.name })
        .from(apps)
        .where(eq(apps.projectId, copy.id))
        .orderBy(apps.name);

    // The progress, counted when read: none copied yet.
    expect(await projectDAO.duplication(copy.id)).toEqual({
      copied: 0,
      remaining: 450,
    });
    // Not a copy being copied: no progress.
    expect(await projectDAO.duplication(source.id)).toBeUndefined();

    // One page, then the job fails: its cursor committed with the page.
    const job = await claim();
    job.cursor = (await projectDAO.copyApps(source.id, copy.id, job))!;
    expect(await claim()).toEqual(job);
    expect(await copied()).toHaveLength(200);
    expect(await projectDAO.duplication(copy.id)).toEqual({
      copied: 200,
      remaining: 250,
    });

    // A worker whose claim lapsed copies nothing and moves nothing.
    expect(
      await projectDAO.copyApps(source.id, copy.id, {
        ...job,
        attempts: job.attempts + 1,
      }),
    ).toBeUndefined();
    expect(await copied()).toHaveLength(200);

    // The rerun goes on after the last page copied.
    const rerun = await claim();
    let pages = 0;
    for (
      let cursor = await projectDAO.copyApps(source.id, copy.id, rerun);
      cursor;
      cursor = await projectDAO.copyApps(source.id, copy.id, rerun)
    ) {
      rerun.cursor = cursor;
      pages += 1;
    }
    expect(pages).toBe(2);
    const copies = await copied();
    expect(copies.map(({ name }) => name)).toEqual(
      Array.from({ length: 450 }, (_, i) => `a${String(i).padStart(3, "0")}`),
    );
    // Each copy has an id of its own.
    expect(new Set(copies.map(({ id }) => id)).size).toBe(450);
    expect(await projectDAO.duplication(copy.id)).toEqual({
      copied: 450,
      remaining: 0,
    });

    // A deleted copy stops the job.
    await projectDAO.delete(copy.id);
    expect(
      await projectDAO.copyApps(source.id, copy.id, { ...rerun, cursor: null }),
    ).toBeUndefined();
  });

  it("copies the same source twice at once into two copies", async () => {
    const source = await project();
    await appOf(source.id);
    const copies = await Promise.all([
      duplicate(source.id),
      duplicate(source.id),
    ]);
    for (const copy of copies) {
      const [job] = await db
        .select({
          id: jobRows.id,
          attempts: jobRows.attempts,
          cursor: jobRows.cursor,
        })
        .from(jobRows)
        .where(sql`${jobRows.payload}->>'projectId' = ${copy!.id}`);
      expect(
        await projectDAO.copyApps(source.id, copy!.id, job!),
      ).toBeDefined();
      expect(await db.$count(apps, eq(apps.projectId, copy!.id))).toBe(1);
    }
  });

  it("deletes a project with its jobs in one statement", async () => {
    const { id } = await project();
    const app = await appOf(id);
    await db.insert(featureFlags).values({ projectId: id, key: "a", type: "boolean" });
    await segmentDAO.create({ projectId: id, name: "s", rules: [] });
    process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    const connection = await alertConnectionDAO.create({ name: "w", type: "webhook", config: {}, secrets: { url: "http://h/1" } });
    const channel = requiredRow(
      await alertChannelDAO.create({ name: "c", connectionId: connection.id, projectId: id }),
    );
    expect(
      (await featureFlagDAO.servingConfig(id))?.segments,
    ).toHaveLength(1);
    expect(await alertChannelDAO.findById(channel.id)).toBeDefined();

    expect(await projectDAO.delete(id, 3_600_000)).toEqual({ id });
    expect(await projectDAO.findById(id)).toBeUndefined();
    expect(await scopeDAO.check("nobody", ["admin"], id)).toBeUndefined();
    expect(await queuedFor(id)).toEqual([
      { name: "app.purge", payload: { projectId: id }, delayed: true },
      { name: "project.delete", payload: { projectId: id }, delayed: false },
    ]);
    // The apps, flags, segments and channels are left for the job; the
    // flags and segments no longer serve, and the channels deliver nothing.
    expect(await appDAO.findById(app.id)).toBeDefined();
    expect(await db.$count(featureFlags, eq(featureFlags.projectId, id))).toBe(1);
    expect(await featureFlagDAO.servingConfig(id)).toBeUndefined();
    expect(await alertChannelDAO.findById(channel.id)).toBeUndefined();
    // An inactive project cannot be copied or reached through a new link.
    const rule = await permissionRuleDAO.create({ name: "r", group: "g", isEnabled: true, projectIds: [id] });
    expect(await scopeDAO.check("nobody", ["g"], id)).toBeUndefined();
    expect(await permissionRuleDAO.projects(rule.id)).toEqual([]);
    expect(await permissionRuleDAO.findById(rule.id)).toMatchObject({ projectCount: 0, projects: [] });
    expect(await projectDAO.list(scopeDAO.page("nobody", ["g"], {}))).toEqual([]);
    expect(await projectDAO.search("", { limit: 200 })).not.toContainEqual(expect.objectContaining({ id }));
    expect(await duplicate(id)).toBeUndefined();
    // A repeat, purge asked or not, deletes and queues nothing.
    expect(await projectDAO.delete(id, 0)).toBeUndefined();
    expect(await queuedFor(id)).toHaveLength(2);
  });

  it("queues no purge for a delete without one", async () => {
    const { id } = await project();
    await projectDAO.delete(id);
    expect(await queuedFor(id)).toEqual([
      { name: "project.delete", payload: { projectId: id }, delayed: false },
    ]);
  });

  it("keeps the inactive project until its children are removed and the current job finishes", async () => {
    const { id } = await project("pending removal");
    await db.insert(featureFlags).values({ projectId: id, key: "flag", type: "boolean" });
    await projectDAO.delete(id);
    const [job] = await db.select({ id: jobRows.id, attempts: jobRows.attempts, cursor: jobRows.cursor })
      .from(jobRows).where(sql`${jobRows.payload}->>'projectId' = ${id} and ${jobRows.name} = 'project.delete'`);
    expect(await db.select({ active: projects.active }).from(projects).where(eq(projects.id, id))).toEqual([{ active: false }]);
    expect(await projectDAO.search("pending removal", {})).toEqual([]);
    await expect(Promise.resolve(projectDAO.deleteInactive(id, requiredRow(job)))).rejects.toThrow();
    await featureFlagDAO.deleteByProject(id);
    await projectDAO.deleteInactive(id, { ...requiredRow(job), attempts: requiredRow(job).attempts + 1 });
    expect(await db.$count(projects, eq(projects.id, id))).toBe(1);
    await projectDAO.deleteInactive(id, requiredRow(job));
    expect(await db.$count(projects, eq(projects.id, id))).toBe(0);
  });

  it("refuses to create an app under an inactive project", async () => {
    const { id } = await project();
    await projectDAO.delete(id);
    expect(await appDAO.create({ projectId: id, name: "late", platform: "service" })).toBeUndefined();
  });

  it("keeps the inactive project while an app that raced the delete is still active, until the job deletes it", async () => {
    const { id } = await project();
    await projectDAO.delete(id);
    const [job] = await db.select({ id: jobRows.id, attempts: jobRows.attempts, cursor: jobRows.cursor })
      .from(jobRows).where(sql`${jobRows.payload}->>'projectId' = ${id} and ${jobRows.name} = 'project.delete'`);
    const claim = requiredRow(job);
    const [late] = await db.insert(apps).values({ projectId: id, name: "late", platform: "service" }).returning({ id: apps.id });
    await expect(Promise.resolve(projectDAO.deleteInactive(id, claim))).rejects.toThrow();
    const step = await appDAO.deleteNext(id, claim);
    expect(step?.cursor).toBe(requiredRow(late).id);
    await appDAO.deleteInactive(requiredRow(late).id);
    await projectDAO.deleteInactive(id, claim);
    expect(await db.$count(projects, eq(projects.id, id))).toBe(0);
  });

  it("counts a project's apps, flags and open issues", async () => {
    const counted = await project("Counted");
    const other = await project("Other");
    const app = await appOf(counted.id, "backend");
    await openIssues(app.id, 2);
    await openIssues(app.id, 1, "resolved");
    await openIssues((await appOf(other.id)).id, 1);
    await db.insert(featureFlags).values([
      { projectId: counted.id, key: "a", type: "boolean" },
      { projectId: other.id, key: "a", type: "boolean" },
    ]);

    const counts = { appCount: 1, openIssues: 2, flags: 1 };
    expect(await projectDAO.findById(counted.id)).toEqual({
      ...counted,
      updatedAt: expect.any(String),
      ...counts,
    });
    expect(
      (await projectDAO.list(admin({ limit: 200 }))).find(
        ({ id }) => id === counted.id,
      ),
    ).toEqual({
      ...counted,
      updatedAt: expect.any(String),
      ...counts,
      canWrite: true,
    });
    expect(await projectDAO.findById(crypto.randomUUID())).toBeUndefined();
  });

  it("stops counting open issues at 1000", async () => {
    const noisy = await project();
    const app = await appOf(noisy.id);
    await openIssues(app.id, 1001);

    expect(await projectDAO.findById(noisy.id)).toMatchObject({
      openIssues: 1000,
    });
    expect(
      (await projectDAO.list(admin({ limit: 200 }))).find(
        ({ id }) => id === noisy.id,
      ),
    ).toMatchObject({ openIssues: 1000 });
  });
});

describe("projectDAO.search", () => {
  it("finds projects by name prefix, case-insensitive, in name order", async () => {
    const prefix = `s${crypto.randomUUID().slice(0, 8)}`;
    for (const name of ["Beta", "alpine", "Alpha"])
      await project(`${prefix}${name}`);

    expect(
      (await projectDAO.search(`${prefix}AL`, {})).map(({ name }) => name),
    ).toEqual([`${prefix}Alpha`, `${prefix}alpine`]);
    // A wildcard is a plain character, not a pattern.
    expect(await projectDAO.search(`${prefix}%`, {})).toEqual([]);

    // Page by page, the cursor being the last row's id and name.
    const names: string[] = [];
    let last: { id: string; name: string } | undefined;
    for (let page = 0; page < 4; page++) {
      const rows = await projectDAO.search(prefix.toUpperCase(), {
        limit: 1,
        cursor: last?.id,
        cursorName: last?.name,
      });
      names.push(...rows.map(({ name }) => name));
      last = rows.at(-1);
    }
    expect(names).toEqual([
      `${prefix}Alpha`,
      `${prefix}alpine`,
      `${prefix}Beta`,
    ]);
  });

  it("lists every project in name order for an empty search", async () => {
    const rows = await projectDAO.search("", { limit: 200 });
    expect(rows.length).toBeGreaterThan(0);
    const names = rows.map(({ name }) => name.toLowerCase());
    expect(names).toEqual(names.toSorted());
  });

  it("marks the projects a rule or grant links, past the 200 its list names", async () => {
    const prefix = `m${crypto.randomUUID().slice(0, 8)}`;
    const ids: string[] = [];
    for (let i = 0; i < 201; i++)
      ids.push((await project(`${prefix}${String(i).padStart(3, "0")}`)).id);
    const rule = await permissionRuleDAO.create({
      name: prefix,
      group: prefix,
      projectIds: ids,
    });
    const grant = await permissionGrantDAO.create({
      identityId: prefix,
      projectIds: [ids[0]!],
    });
    const linked = async (source: string) =>
      (await projectDAO.search(prefix, { limit: 200, source })).map(
        ({ linked }) => linked,
      );

    expect((await linked(rule.id)).every(Boolean)).toBe(true);
    expect(
      await projectDAO.search(`${prefix}200`, { source: rule.id }),
    ).toEqual([{ id: ids[200]!, name: `${prefix}200`, linked: true }]);
    expect((await linked(grant.id)).filter(Boolean)).toHaveLength(1);
    expect((await projectDAO.search(`${prefix}000`, {}))[0]).not.toHaveProperty(
      "linked",
    );
  });
});
