import { describe, expect, it } from "bun:test";
import { db } from "db";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { scopeDAO } from "db/dao/permissions/scope";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import {
  adminRuleId,
  permissionRules,
  permissionsGrantsProjects,
  permissionsRulesProjects,
} from "db/schema/permissions";
import { eq } from "drizzle-orm";
import { violatedConstraint } from "db/pg-errors";

const uniq = () => crypto.randomUUID().slice(0, 8);
const projectId = async () =>
  (await projectDAO.create({ name: `p-${uniq()}` })).id;

/** `count` new projects, oldest first (ids are UUIDv7). */
async function newProjects(count: number) {
  const created: { id: string; name: string }[] = [];
  for (let i = 0; i < count; i += 1) {
    const { id, name } = await projectDAO.create({ name: `linked-${i}` });
    created.push({ id, name });
  }
  return created;
}

// The first page of an identity's projects, by id, with whether it can write.
const scopeOf = async (identityId: string, groups: string[]) =>
  new Map(
    (
      await projectDAO.list(scopeDAO.page(identityId, groups, { limit: 200 }))
    ).map(({ id, canWrite }) => [id, canWrite]),
  );
type Scope = Awaited<ReturnType<typeof scopeOf>>;
const readable = (scope: Scope) => new Set(scope.keys());
const writable = (scope: Scope) =>
  new Set([...scope].filter(([, canWrite]) => canWrite).map(([id]) => id));

/** The constraint the write violated with `sqlstate`, if it failed so. */
const violation = (write: Promise<unknown>, sqlstate: string) =>
  write.then(
    () => undefined,
    (err: unknown) => violatedConstraint(err, sqlstate),
  );

const ruleLinks = async (ruleId: string) =>
  (
    await db
      .select({ projectId: permissionsRulesProjects.projectId })
      .from(permissionsRulesProjects)
      .where(eq(permissionsRulesProjects.permissionRuleId, ruleId))
  ).map((row) => row.projectId);

const grantLinks = async (grantId: string) =>
  (
    await db
      .select({ projectId: permissionsGrantsProjects.projectId })
      .from(permissionsGrantsProjects)
      .where(eq(permissionsGrantsProjects.permissionGrantId, grantId))
  ).map((row) => row.projectId);

describe("scopeDAO", () => {
  it("unites the projects of the identity's enabled group rules", async () => {
    const [first, second] = [await projectId(), await projectId()];
    const [teamA, teamB] = [`a-${uniq()}`, `b-${uniq()}`];
    for (const [group, project] of [
      [teamA, first],
      [teamB, second],
    ] as const)
      await permissionRuleDAO.create({
        name: group,
        group,
        projectIds: [project],
        isEnabled: true,
      });

    expect(readable(await scopeOf("u", [teamA, teamB]))).toEqual(
      new Set([first, second]),
    );
    expect(readable(await scopeOf("u", [teamA]))).toEqual(new Set([first]));
    expect((await scopeOf("nobody", ["unknown"])).size).toBe(0);
  });

  it("ignores disabled rules and grants, and writes only through write links", async () => {
    const [first, second] = [await projectId(), await projectId()];
    const group = `team-${uniq()}`;
    const identityId = `id-${uniq()}`;
    const rule = await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: [first],
    });
    const grant = await permissionGrantDAO.create({
      identityId,
      projectIds: [second],
      isEnabled: false,
    });
    expect((await scopeOf(identityId, [group])).size).toBe(0);

    await permissionRuleDAO.update(rule.id, { isEnabled: true });
    await permissionGrantDAO.update(grant.id, { isEnabled: true });
    const enabled = await scopeOf(identityId, [group]);
    expect(readable(enabled)).toEqual(new Set([first, second]));
    expect(writable(enabled)).toEqual(new Set());

    // Write per project: the rule writes, the grant still only reads.
    await permissionRuleDAO.update(rule.id, { canWrite: true });
    expect(writable(await scopeOf(identityId, [group]))).toEqual(
      new Set([first]),
    );
    expect(await scopeDAO.check(identityId, [group], first)).toEqual({
      writable: true,
    });
    expect(await scopeDAO.check(identityId, [group], second)).toEqual({
      writable: false,
    });
    expect(
      await scopeDAO.check(identityId, [group], await projectId()),
    ).toBeUndefined();
  });

  it("reaches the apps of the scoped projects", async () => {
    const project = await projectId();
    const app = (await appDAO.create({
      projectId: project,
      name: "a",
      platform: "frontend",
    }))!;
    const group = `apps-${uniq()}`;
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: [project],
      isEnabled: true,
    });

    expect(await scopeDAO.app("u", [group], app.id)).toEqual({
      projectId: project,
      writable: false,
    });
    expect(await scopeDAO.app("u", [], app.id)).toBeUndefined();
  });

  it("admits a rule or grant with no projects, with an empty scope", async () => {
    const group = `empty-${uniq()}`;
    await permissionRuleDAO.create({ name: group, group, isEnabled: true });
    await permissionGrantDAO.create({ identityId: "empty", isEnabled: true });
    expect((await scopeOf("empty", [group])).size).toBe(0);
  });

  it("gives the admin group every project, one created later too", async () => {
    await permissionRuleDAO.setAdminGroup("Admins");
    const early = await projectId();
    const scope = await scopeOf(`root-${uniq()}`, ["admins"]);
    expect(scope.get(early)).toBe(true);
    expect(writable(scope)).toEqual(readable(scope));
    expect(await scopeDAO.check("root", ["admins"], await projectId())).toEqual(
      { writable: true },
    );
  });

  it("reaches through any number of sources", async () => {
    // 250 read-only rules of one group, 50 of another: only the last links
    // the project, and it alone can write.
    const project = await projectId();
    const app = (await appDAO.create({
      projectId: project,
      name: "many",
      platform: "service",
    }))!;
    const groups = [`many-${uniq()}`, `many-${uniq()}`];
    const rules = await db
      .insert(permissionRules)
      .values(
        Array.from({ length: 300 }, (_, i) => ({
          name: `many-${i}-${uniq()}`,
          group: groups[i < 250 ? 0 : 1]!,
          isEnabled: true,
        })),
      )
      .returning({ id: permissionRules.id });
    await db
      .update(permissionRules)
      .set({ canWrite: true })
      .where(eq(permissionRules.id, rules.at(-1)!.id));
    await db
      .insert(permissionsRulesProjects)
      .values({ permissionRuleId: rules.at(-1)!.id, projectId: project });

    expect(await scopeDAO.check("many", groups, project)).toEqual({
      writable: true,
    });
    expect(await scopeDAO.app("many", groups, app.id)).toEqual({
      projectId: project,
      writable: true,
    });
    expect((await scopeOf("many", groups)).get(project)).toBe(true);
  });

  it("pages a user's projects newest first", async () => {
    const ids = [await projectId(), await projectId(), await projectId()];
    const group = `pager-${uniq()}`;
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: ids,
      isEnabled: true,
    });

    const first = await projectDAO.list(
      scopeDAO.page("u", [group], { limit: 2 }),
    );
    const second = await projectDAO.list(
      scopeDAO.page("u", [group], { limit: 2, cursor: first.at(-1)!.id }),
    );
    expect([...first, ...second].map(({ id }) => id)).toEqual(ids.toReversed());
  });
});

describe("permissionRuleDAO", () => {
  it("creates a rule with its links, the group lowercased and the flags off", async () => {
    const [first, second] = [await projectId(), await projectId()];
    const rule = await permissionRuleDAO.create({
      name: "Team Alpha",
      group: "Team Alpha",
      projectIds: [first, second],
    });
    expect(rule).toMatchObject({
      name: "Team Alpha",
      group: "team alpha",
      isEnabled: false,
      canWrite: false,
      projectIds: [first, second],
    });
    expect(await ruleLinks(rule.id)).toEqual([first, second]);
  });

  it("refuses a duplicate name and a missing project", async () => {
    await permissionRuleDAO.create({ name: "dup", group: "dup" });
    expect(
      await violation(
        permissionRuleDAO.create({ name: "dup", group: "x" }),
        "23505",
      ),
    ).toBeString();
    expect(
      await violation(
        permissionRuleDAO.create({
          name: "missing",
          group: "missing",
          projectIds: [crypto.randomUUID()],
        }),
        "23503",
      ),
    ).toBeString();
    const other = await permissionRuleDAO.create({ name: "two", group: "two" });
    expect(
      await violation(
        permissionRuleDAO.update(other.id, { name: "dup" }),
        "23505",
      ),
    ).toBeString();
  });

  it("lists rules newest first, each with its link count and first 8 links", async () => {
    const linked = await newProjects(10);
    const rule = await permissionRuleDAO.create({
      name: `many-${uniq()}`,
      group: "many",
      projectIds: linked.map(({ id }) => id).toReversed(),
    });
    const older = await permissionRuleDAO.create({
      name: `older-${uniq()}`,
      group: "older",
    });
    const newest = await permissionRuleDAO.create({
      name: `newest-${uniq()}`,
      group: "newest",
    });

    const [first] = await permissionRuleDAO.list({ limit: 1 });
    expect(first!.id).toBe(newest.id);
    expect(
      (await permissionRuleDAO.list({ limit: 2, cursor: newest.id })).map(
        ({ id }) => id,
      ),
    ).toEqual([older.id, rule.id]);

    // Link-index order: the oldest projects, whatever order they came in.
    expect(await permissionRuleDAO.findById(rule.id)).toMatchObject({
      projectCount: 10,
      projects: linked.slice(0, 8),
    });
    const page = await permissionRuleDAO.projects(rule.id, { limit: 6 });
    expect(page).toEqual(linked.slice(0, 6));
    expect(
      await permissionRuleDAO.projects(rule.id, {
        limit: 6,
        cursor: page.at(-1)!.id,
      }),
    ).toEqual(linked.slice(6));
  });

  it("adds and removes links, idempotently, a removal winning", async () => {
    const [first, second] = [await projectId(), await projectId()];
    const rule = await permissionRuleDAO.create({
      name: `grow-${uniq()}`,
      group: "grow",
      projectIds: [first],
    });
    const patch = (change: {
      addProjectIds?: string[];
      removeProjectIds?: string[];
    }) => permissionRuleDAO.update(rule.id, change);

    await patch({ addProjectIds: [first, second] });
    expect((await ruleLinks(rule.id)).toSorted()).toEqual(
      [first, second].toSorted(),
    );
    await patch({ addProjectIds: [second] });
    expect(await ruleLinks(rule.id)).toHaveLength(2);
    for (let i = 0; i < 2; i += 1) {
      await patch({ removeProjectIds: [first] });
      expect(await ruleLinks(rule.id)).toEqual([second]);
    }
    await patch({ addProjectIds: [first, second], removeProjectIds: [second] });
    expect(await ruleLinks(rule.id)).toEqual([first]);

    // Fields alone leave the links as they are.
    expect(
      await permissionRuleDAO.update(rule.id, {
        name: "Renamed",
        group: "OPS",
        isEnabled: true,
        canWrite: true,
      }),
    ).toMatchObject({
      name: "Renamed",
      group: "ops",
      isEnabled: true,
      canWrite: true,
    });
    expect(await ruleLinks(rule.id)).toEqual([first]);
  });

  it("changes nothing for an unknown or the admin rule, and hides the admin rule", async () => {
    expect(
      await permissionRuleDAO.update(crypto.randomUUID(), { name: "x" }),
    ).toBeUndefined();
    expect(
      await permissionRuleDAO.update(adminRuleId, { isEnabled: false }),
    ).toBeUndefined();
    await permissionRuleDAO.delete(adminRuleId);
    expect(await permissionRuleDAO.findById(adminRuleId)).toBeUndefined();
    expect(await permissionRuleDAO.projects(adminRuleId)).toEqual([]);
    expect(
      (await permissionRuleDAO.list({ limit: 200 })).some(
        ({ id }) => id === adminRuleId,
      ),
    ).toBe(false);
    const [admin] = await db
      .select({ isEnabled: permissionRules.isEnabled })
      .from(permissionRules)
      .where(eq(permissionRules.id, adminRuleId));
    expect(admin?.isEnabled).toBe(true);
  });

  it("deletes a rule with its links, and a project's links with the project", async () => {
    const [kept, dropped] = [await projectId(), await projectId()];
    const rule = await permissionRuleDAO.create({
      name: `del-${uniq()}`,
      group: "del",
      projectIds: [kept, dropped],
    });
    const grant = await permissionGrantDAO.create({
      identityId: `del-${uniq()}`,
      projectIds: [dropped],
    });

    await projectDAO.delete(dropped, async () => {});
    expect(await ruleLinks(rule.id)).toEqual([kept]);
    expect(await grantLinks(grant.id)).toEqual([]);

    await permissionRuleDAO.delete(rule.id);
    await permissionRuleDAO.delete(rule.id);
    expect(await ruleLinks(rule.id)).toEqual([]);
  });
});

describe("permissionGrantDAO", () => {
  it("creates a grant with its links, the label null when omitted", async () => {
    const project = await projectId();
    const grant = await permissionGrantDAO.create({
      identityId: `g-${uniq()}`,
      projectIds: [project],
      isEnabled: true,
      canWrite: true,
    });
    expect(grant).toMatchObject({
      label: null,
      isEnabled: true,
      canWrite: true,
      projectIds: [project],
    });
    expect(await grantLinks(grant.id)).toEqual([project]);
  });

  it("refuses a duplicate identity and a missing project", async () => {
    await permissionGrantDAO.create({ identityId: "dup" });
    expect(
      await violation(
        permissionGrantDAO.create({ identityId: "dup" }),
        "23505",
      ),
    ).toBeString();
    expect(
      await violation(
        permissionGrantDAO.create({
          identityId: "missing",
          projectIds: [crypto.randomUUID()],
        }),
        "23503",
      ),
    ).toBeString();
    const other = await permissionGrantDAO.create({ identityId: "two" });
    expect(
      await violation(
        permissionGrantDAO.update(other.id, { identityId: "dup" }),
        "23505",
      ),
    ).toBeString();
  });

  it("searches by identity prefix, ignoring case, a page at a time", async () => {
    const project = await projectDAO.create({ name: "linked" });
    const prefix = `Search-${uniq()}`;
    const [b, a, c] = [`${prefix}-b`, `${prefix}-A`, `${prefix}-c`];
    for (const identityId of [b, a, c])
      await permissionGrantDAO.create({
        identityId,
        projectIds: identityId === a ? [project.id] : [],
      });

    const all = await permissionGrantDAO.search(prefix.toLowerCase(), {});
    expect(all.map(({ identityId }) => identityId)).toEqual([a, b, c]);
    expect(all[0]).toMatchObject({
      projectCount: 1,
      projects: [{ id: project.id, name: "linked" }],
    });
    const first = await permissionGrantDAO.search(prefix, { limit: 2 });
    expect(first.map(({ identityId }) => identityId)).toEqual([a, b]);
    expect(
      (
        await permissionGrantDAO.search(prefix, {
          limit: 2,
          cursor: first[1]!.id,
          cursorIdentity: b,
        })
      ).map(({ identityId }) => identityId),
    ).toEqual([c]);
    expect(await permissionGrantDAO.search(`${prefix}-z`, {})).toEqual([]);
  });

  it("names a grant's first 8 links, counts them all and pages through them", async () => {
    const linked = await newProjects(10);
    const grant = await permissionGrantDAO.create({
      identityId: `many-${uniq()}`,
      projectIds: linked.map(({ id }) => id).toReversed(),
    });
    expect(await permissionGrantDAO.findById(grant.id)).toMatchObject({
      projectCount: 10,
      projects: linked.slice(0, 8),
    });
    const page = await permissionGrantDAO.projects(grant.id, { limit: 6 });
    expect(page).toEqual(linked.slice(0, 6));
    expect(
      await permissionGrantDAO.projects(grant.id, {
        limit: 6,
        cursor: page.at(-1)!.id,
      }),
    ).toEqual(linked.slice(6));
    expect(
      await permissionGrantDAO.findById(crypto.randomUUID()),
    ).toBeUndefined();
  });

  it("patches its fields and links, and changes nothing for an unknown grant", async () => {
    const [first, second] = [await projectId(), await projectId()];
    const grant = await permissionGrantDAO.create({
      identityId: `patch-${uniq()}`,
      label: "before",
      projectIds: [first],
    });

    expect(
      await permissionGrantDAO.update(grant.id, { isEnabled: true }),
    ).toMatchObject({ isEnabled: true });
    expect(await grantLinks(grant.id)).toEqual([first]);
    expect(
      await permissionGrantDAO.update(grant.id, {
        identityId: `${grant.identityId}-renamed`,
        label: "after",
        addProjectIds: [second],
        removeProjectIds: [first],
        canWrite: true,
      }),
    ).toMatchObject({
      identityId: `${grant.identityId}-renamed`,
      label: "after",
      canWrite: true,
    });
    expect(await grantLinks(grant.id)).toEqual([second]);
    expect(
      await permissionGrantDAO.update(crypto.randomUUID(), { label: "x" }),
    ).toBeUndefined();

    await permissionGrantDAO.delete(grant.id);
    await permissionGrantDAO.delete(grant.id);
    expect(await grantLinks(grant.id)).toEqual([]);
  });
});
