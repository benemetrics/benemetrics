import { describe, expect, it } from "bun:test";
import { db } from "db";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { scopeDAO } from "db/dao/permissions/scope";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import { apps } from "db/schema/apps";
import { issues } from "db/schema/issues";
import { featureFlags } from "db/schema/feature-flags";
import { eq } from "drizzle-orm";

// The admin rule's group, as the migration seeds it.
const admin = scopeDAO.page.bind(null, "nobody", ["admin"]);

const project = (name = "p") => projectDAO.create({ name });

const appOf = async (projectId: string, platform = "service") =>
  (await appDAO.create({ projectId, name: "a", platform }))!;

const openIssues = (appId: string, count: number, status = "unresolved") =>
  db.insert(issues).values(
    Array.from({ length: count }, () => ({
      appId,
      fingerprint: crypto.randomUUID(),
      lastSeen: new Date().toISOString(),
      status,
    })),
  );

describe("projectDAO", () => {
  it("creates a project the admin rule reaches", async () => {
    const created = await project("Shop");
    expect(created).toMatchObject({ name: "Shop", description: "" });
    expect(await projectDAO.findById(created.id)).toEqual(created);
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

  it("duplicates a project, keeping a default name within 200 characters", async () => {
    const source = await projectDAO.create({
      name: "x".repeat(200),
      description: "kept",
    });
    const copy = (await projectDAO.duplicate(source.id, {}))!;
    expect(copy).toMatchObject({
      name: `${"x".repeat(193)} (copy)`,
      description: "kept",
    });
    expect(copy.id > source.id).toBe(true);
    expect(await scopeDAO.check("nobody", ["admin"], copy.id)).toBeDefined();
    expect(
      await projectDAO.duplicate(source.id, { name: "named", description: "" }),
    ).toMatchObject({ name: "named", description: "" });
    expect(await projectDAO.duplicate(crypto.randomUUID(), {})).toBeUndefined();
  });

  it("copies the source's apps a page at a time, once each", async () => {
    const source = await project();
    const sourceApps = await db
      .insert(apps)
      .values(
        Array.from({ length: 450 }, (_, i) => ({
          projectId: source.id,
          name: `a${i}`,
          platform: "service" as const,
        })),
      )
      .returning({ id: apps.id });
    const copy = (await projectDAO.duplicate(source.id, {}))!;
    const copyAll = async () => {
      let pages = 0;
      for (
        let after = await projectDAO.copyApps(source.id, copy.id);
        after;
        after = await projectDAO.copyApps(source.id, copy.id, after)
      )
        pages += 1;
      return pages;
    };

    expect(await copyAll()).toBe(3);
    const hex = (id: string) => id.replaceAll("-", "");
    const copies = await db
      .select({ id: apps.id })
      .from(apps)
      .where(eq(apps.projectId, copy.id));
    // Each copy is its source app with the duplication's timestamp.
    expect(copies.map(({ id }) => hex(id).slice(12)).sort()).toEqual(
      sourceApps.map(({ id }) => hex(id).slice(12)).sort(),
    );
    expect(new Set(copies.map(({ id }) => hex(id).slice(0, 12)))).toEqual(
      new Set([hex(copy.id).slice(0, 12)]),
    );
    // A redelivered job starts over and copies nothing twice.
    expect(await copyAll()).toBe(3);
    expect(await db.$count(apps, eq(apps.projectId, copy.id))).toBe(450);
    // A deleted copy stops the job.
    await projectDAO.delete(copy.id, async () => {});
    expect(await projectDAO.copyApps(source.id, copy.id)).toBeUndefined();
  });

  it("deletes a project with its job's queueing, or not at all", async () => {
    const { id } = await project();
    const app = await appOf(id);

    await expect(
      projectDAO.delete(id, () => Promise.reject(new Error("NATS down"))),
    ).rejects.toThrow("NATS down");
    expect(await projectDAO.exists(id)).toBe(true);

    await projectDAO.delete(id, async () => {});
    expect(await projectDAO.exists(id)).toBe(false);
    expect(await projectDAO.findById(id)).toBeUndefined();
    expect(await scopeDAO.check("nobody", ["admin"], id)).toBeUndefined();
    // The apps are left for the job.
    expect(await appDAO.findById(app.id)).toBeDefined();
    // Nothing links or copies it any more.
    await expect(
      permissionRuleDAO.create({ name: "r", group: "g", projectIds: [id] }),
    ).rejects.toThrow();
    expect(await projectDAO.duplicate(id, {})).toBeUndefined();
    // A repeat deletes nothing and fails nothing.
    await projectDAO.delete(id, async () => {});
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

    expect(await projectDAO.overview(counted.id)).toEqual({
      id: counted.id,
      name: "Counted",
      description: "",
      updatedAt: expect.any(String),
      appCount: 1,
      openIssues: 2,
      flags: 1,
    });
    expect(
      (await projectDAO.overviews(admin({ limit: 200 }))).find(
        ({ id }) => id === counted.id,
      ),
    ).toEqual({
      id: counted.id,
      name: "Counted",
      description: "",
      updatedAt: expect.any(String),
      appCount: 1,
      openIssues: 2,
      apps: [{ id: app.id, name: "a" }],
      canWrite: true,
    });
    expect(await projectDAO.overview(crypto.randomUUID())).toBeUndefined();
  });

  it("stops counting open issues at 1000 and names a card's first 8 apps", async () => {
    const noisy = await project();
    const appIds = (
      await db
        .insert(apps)
        .values(
          Array.from({ length: 10 }, (_, i) => ({
            projectId: noisy.id,
            name: `a${i}`,
            platform: "service" as const,
          })),
        )
        .returning({ id: apps.id })
    ).map(({ id }) => id);
    await openIssues(appIds[0]!, 1001);

    expect(await projectDAO.overview(noisy.id)).toMatchObject({
      appCount: 10,
      openIssues: 1000,
    });
    const card = (await projectDAO.overviews(admin({ limit: 200 }))).find(
      ({ id }) => id === noisy.id,
    )!;
    expect(card).toMatchObject({ appCount: 10, openIssues: 1000 });
    expect(card.apps.map(({ id }) => id)).toEqual(
      appIds.toSorted().slice(0, 8),
    );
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
