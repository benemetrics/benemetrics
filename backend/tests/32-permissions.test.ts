/**
 * Integration: permissions across the identity provider and the Redis
 * cache. Real IdP tokens carry the groups; the access answers are cached
 * per user and retired by the permission writes. The scope SQL is a DAO
 * test and the routes are unit tests.
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { db } from "db";
import { eq, inArray } from "drizzle-orm";
import { permissionsRulesProjects } from "db/schema/permissions";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { oidcProvider } from "e2e/oidc-provider";
import { accessFor } from "../access";
import { forget, keys } from "../cache";
import { handleFetch, makeApiRequest, TEST_ORIGIN, uniq } from "./test-helpers";

const admin = makeApiRequest(() => TEST_ORIGIN);
let projectId = "";

beforeAll(async () => {
  projectId = (await projectDAO.create({ name: `Perm-${uniq()}` })).id;
});

/** The ids of the projects a token with these claims lists. */
async function listed(claims: { sub: string; groups: string[] }) {
  const token = await oidcProvider.sign({ claims });
  const response = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as Array<{ id: string }>).map(({ id }) => id);
}

describe("permissions with real tokens", () => {
  it("lists a group's projects only while its rule is enabled", async () => {
    const group = `late-${uniq()}`;
    const claims = { sub: `late-${uniq()}`, groups: [group] };
    expect(await listed(claims)).toEqual([]);

    const rule = (await (
      await admin("POST", "/api/permissions/rules", {
        name: group,
        group,
        isEnabled: true,
        projectIds: [projectId],
      })
    ).json()) as { id: string };
    // The rule write retires the cached scopes: no restart, no TTL wait.
    expect(await listed(claims)).toEqual([projectId]);

    await admin("PATCH", `/api/permissions/rules/${rule.id}`, {
      isEnabled: false,
    });
    expect(await listed(claims)).toEqual([]);
  });

  it("admits a user holding only a direct grant on the issuer's subject", async () => {
    const sub = `direct-${uniq()}`;
    expect(await listed({ sub, groups: [] })).toEqual([]);

    await permissionGrantDAO.create({
      identityId: `${process.env.OIDC_ISSUER}-${sub}`,
      projectIds: [projectId],
      isEnabled: true,
    });
    await forget(keys.scopes);
    expect(await listed({ sub, groups: [] })).toEqual([projectId]);
  });

  it("lists by the token's current groups, with no cache in between", async () => {
    const group = `moved-${uniq()}`;
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: [projectId],
      isEnabled: true,
    });
    const sub = `moved-${uniq()}`;

    expect(await listed({ sub, groups: [] })).not.toContain(projectId);
    expect(await listed({ sub, groups: [group] })).toContain(projectId);
    expect(await listed({ sub, groups: [] })).not.toContain(projectId);
  });

  it("holds an opened project's answer per user until the scopes are forgotten", async () => {
    const project = await projectDAO.create({ name: `Scoped-${uniq()}` });
    const [group, other] = [`scope-${uniq()}`, `other-${uniq()}`];
    for (const [name, projectIds] of [
      [group, [project.id]],
      [other, []],
    ] as const)
      await permissionRuleDAO.create({
        name,
        group: name,
        projectIds: [...projectIds],
        isEnabled: true,
      });
    const sub = `member-${uniq()}`;
    const status = async (groups: string[]) =>
      (
        await admin(
          "GET",
          `/api/projects/${project.id}`,
          undefined,
          `Bearer ${await oidcProvider.sign({ claims: { sub, groups } })}`,
        )
      ).status;

    expect(await status([group])).toBe(200);
    // Cached per user id, not per groups: it holds until the next
    // permission change (or the TTL).
    expect(await status([other])).toBe(200);
    await forget(keys.scopes);
    expect(await status([other])).toBe(404);
  });
});

describe("a user restricted to one project", () => {
  it("reads what it is linked to, changes nothing, and cannot reach the rest", async () => {
    const [mine, other] = await Promise.all([
      projectDAO.create({ name: `Mine-${uniq()}` }),
      projectDAO.create({ name: `Other-${uniq()}` }),
    ]);
    const group = `readers-${uniq()}`;
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: [mine.id],
      isEnabled: true,
    });
    const token = `Bearer ${await oidcProvider.sign({
      claims: { sub: `reader-${uniq()}`, groups: [group] },
    })}`;
    const asReader = async (method: string, path: string, body?: unknown) =>
      (await admin(method, path, body, token)).status;
    const apps = async (id: string) =>
      (await (await admin("GET", `/api/projects/${id}/apps`)).json()) as {
        data?: unknown[];
      };

    expect(await asReader("GET", `/api/projects/${mine.id}`)).toBe(200);
    expect(await asReader("GET", `/api/projects/${mine.id}/apps`)).toBe(200);
    expect(await asReader("GET", `/api/projects/${other.id}`)).toBe(404);
    expect(await asReader("GET", `/api/projects/${other.id}/apps`)).toBe(404);

    expect(
      await asReader("PATCH", `/api/projects/${mine.id}`, { name: "Renamed" }),
    ).toBe(403);
    expect(
      await asReader("POST", `/api/projects/${mine.id}/apps`, {
        name: "web",
        platform: "frontend",
      }),
    ).toBe(403);
    expect(await asReader("POST", "/api/projects", { name: "New" })).toBe(403);
    expect(await asReader("DELETE", `/api/projects/${mine.id}`)).toBe(403);
    expect(await asReader("DELETE", `/api/projects/${other.id}`)).toBe(403);
    expect(
      await asReader(
        "DELETE",
        `/api/projects/${other.id}/apps/${crypto.randomUUID()}`,
      ),
    ).toBe(200);

    const seen = await admin("GET", `/api/projects/${mine.id}`);
    expect(((await seen.json()) as { name: string }).name).toBe(mine.name);
    expect(await apps(mine.id)).toEqual(await apps(other.id));
    expect((await admin("GET", `/api/projects/${other.id}`)).status).toBe(200);
  });
});

describe("access cache", () => {
  it("caches opened projects, not listed ones, until the scopes are forgotten", async () => {
    const group = `pager-${uniq()}`;
    const ids = [
      (await projectDAO.create({ name: `Pg-a-${uniq()}` })).id,
      (await projectDAO.create({ name: `Pg-b-${uniq()}` })).id,
    ];
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: ids,
      isEnabled: true,
      canWrite: true,
    });
    const access = accessFor({
      id: `pager-${uniq()}`,
      groups: new Set([group]),
    });

    expect(await access.project(ids[0]!)).toEqual({
      id: ids[0]!,
      writable: true,
    });
    await db
      .delete(permissionsRulesProjects)
      .where(inArray(permissionsRulesProjects.projectId, ids));
    expect(await access.project(ids[1]!)).toBeUndefined();
    expect(await access.project(ids[0]!)).toEqual({
      id: ids[0]!,
      writable: true,
    });
    await forget(keys.scopes);
    expect(await access.project(ids[0]!)).toBeUndefined();
  });

  it("caches an app's answer with its project, until the scopes are forgotten", async () => {
    const group = `app-cache-${uniq()}`;
    const project = await projectDAO.create({ name: `Ac-${uniq()}` });
    const app = (await appDAO.create({
      projectId: project.id,
      name: "cached",
      platform: "service",
    }))!;
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: [project.id],
      isEnabled: true,
    });
    const access = accessFor({
      id: `app-cache-${uniq()}`,
      groups: new Set([group]),
    });
    const answer = { id: app.id, projectId: project.id, writable: false };
    expect(await access.app(app.id)).toEqual(answer);

    await db
      .delete(permissionsRulesProjects)
      .where(eq(permissionsRulesProjects.projectId, project.id));
    expect(await access.app(app.id)).toEqual(answer);
    await forget(keys.scopes);
    expect(await access.app(app.id)).toBeUndefined();
  });
});
