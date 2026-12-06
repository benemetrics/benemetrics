/**
 * API Test: the permission scope engine + the permission routes.
 *
 * The scope of an identity: the projects of its grant plus the projects
 * of the group rules it matches. The view expands that scope into the
 * visible apps and projects.
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { forget, keys } from "../cache";
import { db } from "db";
import { permissionRules } from "db/schema/permissions";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { oidcProvider } from "e2e/oidc-provider";

import { handleFetch, TEST_ORIGIN, uniq } from "./test-helpers";

let projectId = "";
let otherProjectId = "";

type Scope = Awaited<ReturnType<typeof permissionGrantDAO.scope>>;
const readable = (scope: Scope) => new Set(scope.projects.map(({ id }) => id));
const writable = (scope: Scope) =>
  new Set(scope.projects.filter((p) => p.writable).map(({ id }) => id));

// A group rule: the group it applies to. Project links are added via the
// join table (see the route tests below for the API surface).
async function createGroupRule(group: string): Promise<string> {
  const [rule] = await db
    .insert(permissionRules)
    .values({ name: `rule-${group}-${uniq()}`, group, isEnabled: true })
    .returning({ id: permissionRules.id });
  return rule!.id;
}

describe("Permission scope engine", () => {
  beforeAll(async () => {
    projectId = (
      await projectDAO.create({
        name: `Perm-${uniq()}`,
      })
    ).id;
    otherProjectId = (
      await projectDAO.create({
        name: `Perm2-${uniq()}`,
      })
    ).id;
  });

  it("resolves the union of the matching group rules", async () => {
    const [teamA, teamB] = [`team-a-${uniq()}`, `team-b-${uniq()}`];
    await permissionRuleDAO.create({
      name: teamA,
      group: teamA,
      projectIds: [projectId],
      isEnabled: true,
    });
    await permissionRuleDAO.create({
      name: teamB,
      group: teamB,
      projectIds: [otherProjectId],
      isEnabled: true,
    });

    const both = await permissionGrantDAO.scope("group-user", [teamA, teamB]);
    expect(readable(both)).toEqual(new Set([projectId, otherProjectId]));
    const one = await permissionGrantDAO.scope("group-user", [teamA]);
    expect(readable(one)).toEqual(new Set([projectId]));
  });

  it("returns empty when nothing matches", async () => {
    const scope = await permissionGrantDAO.scope("nobody", ["unknown"]);
    expect(scope).toEqual({ projects: [], apps: [] });
  });

  it("ignores disabled rules and grants", async () => {
    const disabledRule = await permissionRuleDAO.create({
      name: `disabled-rule-${uniq()}`,
      group: "disabled-team",
      projectIds: [projectId],
      isEnabled: false,
    });
    const disabledGrant = await permissionGrantDAO.create({
      identityId: `disabled-${uniq()}@example.test`,
      projectIds: [otherProjectId],
      isEnabled: false,
    });

    const scope = await permissionGrantDAO.scope(disabledGrant.identityId, [
      "disabled-team",
    ]);
    expect(scope.projects).toEqual([]);

    // Enabling both brings their scopes back.
    await permissionRuleDAO.update(disabledRule.id, {
      isEnabled: true,
    });
    await permissionGrantDAO.update(disabledGrant.id, {
      isEnabled: true,
    });
    const enabled = await permissionGrantDAO.scope(disabledGrant.identityId, [
      "disabled-team",
    ]);
    expect(readable(enabled)).toEqual(new Set([projectId, otherProjectId]));
    // Neither link grants write, so nothing is writable.
    expect(writable(enabled)).toEqual(new Set());
  });

  it("resolves write access from enabled rules and grants", async () => {
    const rule = await permissionRuleDAO.create({
      name: `writer-${uniq()}`,
      group: "writers",
      projectIds: [projectId],
      isEnabled: true,
      canWrite: true,
    });
    const identity = `writer-${uniq()}@example.test`;
    const grant = await permissionGrantDAO.create({
      identityId: identity,
      projectIds: [otherProjectId],
      isEnabled: true,
      canWrite: true,
    });

    const scope = await permissionGrantDAO.scope(identity, ["writers"]);
    expect(writable(scope)).toEqual(new Set([projectId, otherProjectId]));

    await permissionRuleDAO.update(rule.id, { canWrite: false });
    await permissionGrantDAO.update(grant.id, { canWrite: false });
    const readOnly = await permissionGrantDAO.scope(identity, ["writers"]);
    expect(writable(readOnly)).toEqual(new Set());
    expect(readOnly.apps.some((app) => app.writable)).toBe(false);
    // Read scope survives the write removal.
    expect(readable(readOnly)).toEqual(new Set([projectId, otherProjectId]));
  });

  it("scopes write per project, not globally", async () => {
    const identity = `split-${uniq()}@example.test`;
    const group = `split-group-${uniq()}`;
    await permissionGrantDAO.create({
      identityId: identity,
      projectIds: [projectId],
      isEnabled: true,
      canWrite: false,
    });
    await permissionRuleDAO.create({
      name: `split-rule-${uniq()}`,
      group,
      projectIds: [otherProjectId],
      isEnabled: true,
      canWrite: true,
    });

    const scope = await permissionGrantDAO.scope(identity, [group]);
    // Readable everywhere linked, writable only where a write link exists.
    expect(readable(scope)).toEqual(new Set([projectId, otherProjectId]));
    expect(writable(scope)).toEqual(new Set([otherProjectId]));
  });

  it("requires write access for mutating requests", async () => {
    const group = `readonly-${uniq()}`;
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: [projectId],
      isEnabled: true,
      canWrite: false,
    });
    const token = await oidcProvider.sign({
      claims: { sub: `readonly-${uniq()}`, groups: [group] },
    });
    const headers = { Authorization: `Bearer ${token}` };

    const read = await handleFetch(`${TEST_ORIGIN}/api/projects/${projectId}`, {
      headers,
    });
    expect(read.status).toBe(200);
    const write = await handleFetch(
      `${TEST_ORIGIN}/api/projects/${projectId}`,
      {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ name: `ro-${uniq()}` }),
      },
    );
    expect(write.status).toBe(403);
    expect(await write.json()).toEqual({ error: "Write access required" });
  });

  it("keeps admin-only routes from non-admins", async () => {
    const token = await oidcProvider.sign({
      claims: { sub: `plain-${uniq()}`, groups: [] },
    });
    const create = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: `na-${uniq()}` }),
    });
    expect(create.status).toBe(403);
    expect(await create.json()).toEqual({ error: "Admin access required" });
  });

  it("honours group changes without a restart", async () => {
    // Regression: the gate was a frozen in-process snapshot, so a group
    // added on another replica was ignored here until restart. The empty
    // scope is cached too, so the rule change must reach it through the
    // shared invalidation, exactly as the rule routes do.
    const group = `late-${uniq()}`;
    const token = await oidcProvider.sign({
      claims: { sub: `late-${uniq()}`, groups: [group] },
    });
    const headers = { Authorization: `Bearer ${token}` };

    const before = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
      headers,
    });
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual([]);

    await permissionRuleDAO.create({
      name: `late-${uniq()}`,
      group,
      projectIds: [projectId],
      isEnabled: true,
    });
    await forget(keys.scopes);

    const after = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
      headers,
    });
    expect(after.status).toBe(200);
  });

  it("admits a user holding only a direct grant", async () => {
    // The permissions UI sells direct identity grants; the gate must honour
    // them even when the identity matches no group rule.
    const sub = `direct-${uniq()}`;
    const identityId = `${process.env.OIDC_ISSUER}-${sub}`;
    const token = await oidcProvider.sign({ claims: { sub, groups: [] } });
    const headers = { Authorization: `Bearer ${token}` };

    const before = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
      headers,
    });
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual([]);

    await permissionGrantDAO.create({
      identityId,
      projectIds: [projectId],
      isEnabled: true,
    });
    await forget(keys.scopes);

    const after = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
      headers,
    });
    expect(after.status).toBe(200);
    expect(
      ((await after.json()) as Array<{ id: string }>).some(
        (project) => project.id === projectId,
      ),
    ).toBe(true);
  });

  it("admits a grant or rule with no projects, with an empty scope", async () => {
    const sub = `empty-${uniq()}`;
    const group = `empty-${uniq()}`;
    await permissionGrantDAO.create({
      identityId: `${process.env.OIDC_ISSUER}-${sub}`,
      isEnabled: true,
    });
    await createGroupRule(group);
    await forget(keys.scopes);

    for (const claims of [
      { sub, groups: [] },
      { sub: `rule-${uniq()}`, groups: [group] },
    ]) {
      const token = await oidcProvider.sign({ claims });
      const response = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([]);
    }
  });

  it("expands the scoped projects into their apps", async () => {
    const app = await appDAO.create({
      projectId,
      name: `PermApp-${uniq()}`,
      platform: "frontend",
    });
    const group = `apps-${uniq()}`;
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: [projectId],
      isEnabled: true,
      canWrite: true,
    });

    const scope = await permissionGrantDAO.scope(`apps-${uniq()}`, [group]);
    expect(scope.apps).toContainEqual({
      id: app.id,
      projectId: app.projectId,
      writable: true,
    });
  });

  it("gives an administrator every project and app", async () => {
    const scope = await permissionGrantDAO.adminScope();
    expect(readable(scope)).toContain(projectId);
    expect(readable(scope)).toContain(otherProjectId);
    expect(writable(scope)).toEqual(readable(scope));
  });
});

describe("Permission cache", () => {
  it("reloads the cached scope when the token's groups change", async () => {
    const group = `moved-${uniq()}`;
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: [projectId],
      isEnabled: true,
    });
    const sub = `moved-${uniq()}`;
    const list = async (groups: string[]) => {
      const token = await oidcProvider.sign({ claims: { sub, groups } });
      const response = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return ((await response.json()) as Array<{ id: string }>).map(
        ({ id }) => id,
      );
    };

    // Same user: no invalidation in between, only the IdP groups differ.
    expect(await list([])).not.toContain(projectId);
    expect(await list([group])).toContain(projectId);
    expect(await list([])).not.toContain(projectId);
  });
});
