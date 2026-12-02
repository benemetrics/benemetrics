/**
 * API Test: the permission scope engine + the permission routes.
 *
 * The scope of an identity: the projects of its grant plus the projects
 * of the group rules it matches. The view expands that scope into the
 * visible apps and projects.
 */

import { describe, it, expect, beforeAll, spyOn } from "bun:test";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { invalidatePermissions, projectsAndAppsPermissions } from "../auth";
import type { Permissions } from "db/dao/permissions/grants";
import { db } from "db";
import { permissionRules } from "db/schema/permissions";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { oidcProvider } from "e2e/oidc-provider";

import { handleFetch, TEST_ORIGIN, uniq } from "./test-helpers";

let projectId = "";
let otherProjectId = "";

// A group rule: the group it applies to. Project links are added via the
// join table (see the route tests below for the API surface).
async function createGroupRule(group: string): Promise<string> {
  const [rule] = await db
    .insert(permissionRules)
    .values({ name: `rule-${group}-${uniq()}`, group, isEnabled: true })
    .returning({ id: permissionRules.id });
  return rule!.id;
}

const writable = (scope: Permissions) =>
  Object.keys(scope.projects).filter((id) => scope.projects[id]!.writable);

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

    const both = await permissionGrantDAO.getUserGrantWithPermissions(
      "group-user",
      [teamA, teamB],
    );
    expect(new Set(Object.keys(both.projects))).toEqual(
      new Set([projectId, otherProjectId]),
    );
    const one = await permissionGrantDAO.getUserGrantWithPermissions(
      "group-user",
      [teamA],
    );
    expect(Object.keys(one.projects)).toEqual([projectId]);
  });

  it("returns empty when nothing matches", async () => {
    const scope = await permissionGrantDAO.getUserGrantWithPermissions(
      "nobody",
      ["unknown"],
    );
    expect(scope.projects).toEqual({});
    expect(scope.apps).toEqual({});
    expect(scope.canWrite).toBe(false);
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

    const scope = await permissionGrantDAO.getUserGrantWithPermissions(
      disabledGrant.identityId,
      ["disabled-team"],
    );
    expect(scope.projects).toEqual({});

    // Enabling both brings their scopes back.
    await permissionRuleDAO.update(disabledRule.id, {
      isEnabled: true,
    });
    await permissionGrantDAO.update(disabledGrant.id, {
      isEnabled: true,
    });
    const enabled = await permissionGrantDAO.getUserGrantWithPermissions(
      disabledGrant.identityId,
      ["disabled-team"],
    );
    expect(new Set(Object.keys(enabled.projects))).toEqual(
      new Set([projectId, otherProjectId]),
    );
    // Neither link grants write, so nothing is writable.
    expect(writable(enabled)).toEqual([]);
    expect(enabled.canWrite).toBe(false);
  });

  it("resolves canWrite from enabled rules and grants", async () => {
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

    const scope = await permissionGrantDAO.getUserGrantWithPermissions(
      identity,
      ["writers"],
    );
    expect(scope.canWrite).toBe(true);
    expect(new Set(writable(scope))).toEqual(
      new Set([projectId, otherProjectId]),
    );

    await permissionRuleDAO.update(rule.id, { canWrite: false });
    await permissionGrantDAO.update(grant.id, { canWrite: false });
    const readOnly = await permissionGrantDAO.getUserGrantWithPermissions(
      identity,
      ["writers"],
    );
    expect(readOnly.canWrite).toBe(false);
    expect(writable(readOnly)).toEqual([]);
    // Read scope survives the write removal.
    expect(new Set(Object.keys(readOnly.projects))).toEqual(
      new Set([projectId, otherProjectId]),
    );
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

    const scope = await permissionGrantDAO.getUserGrantWithPermissions(
      identity,
      [group],
    );
    // Readable everywhere linked, writable only where a write link exists.
    expect(new Set(Object.keys(scope.projects))).toEqual(
      new Set([projectId, otherProjectId]),
    );
    expect(writable(scope)).toEqual([otherProjectId]);
    expect(scope.canWrite).toBe(true);
  });

  it("requires canWrite for mutating requests", async () => {
    const group = `readonly-${uniq()}`;
    await createGroupRule(group);
    await invalidatePermissions();
    const token = await oidcProvider.sign({
      claims: { sub: `readonly-${uniq()}`, groups: [group] },
    });
    const headers = { Authorization: `Bearer ${token}` };

    const read = await handleFetch(`${TEST_ORIGIN}/api/projects`, { headers });
    expect(read.status).toBe(200);
    const write = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ name: `ro-${uniq()}` }),
    });
    expect(write.status).toBe(403);
    expect(await write.json()).toEqual({ error: "Write access required" });
  });

  it("honours group changes without a restart", async () => {
    // Regression: the gate was a frozen in-process snapshot, so a group
    // added on another replica 401ed here until restart. The rejection is
    // cached too, so the rule change must reach it through the shared
    // invalidation, exactly as the rule routes do.
    const group = `late-${uniq()}`;
    const token = await oidcProvider.sign({
      claims: { sub: `late-${uniq()}`, groups: [group] },
    });
    const headers = { Authorization: `Bearer ${token}` };

    const before = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
      headers,
    });
    expect(before.status).toBe(401);

    await permissionRuleDAO.create({
      name: `late-${uniq()}`,
      group,
      projectIds: [projectId],
      isEnabled: true,
    });
    await invalidatePermissions();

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
    expect(before.status).toBe(401);

    await permissionGrantDAO.create({
      identityId,
      projectIds: [projectId],
      isEnabled: true,
    });
    await invalidatePermissions();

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
    await invalidatePermissions();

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
      platform: "javascript",
    });
    const group = `apps-${uniq()}`;
    await permissionRuleDAO.create({
      name: group,
      group,
      projectIds: [projectId],
      isEnabled: true,
      canWrite: true,
    });

    const scope = await permissionGrantDAO.getUserGrantWithPermissions(
      `apps-${uniq()}`,
      [group],
    );
    expect(scope.apps[app.id]).toBe(projectId);
    expect(scope.projects[projectId]).toMatchObject({ writable: true });
    expect(scope.projects[projectId]!.apps).toContain(app.id);
  });

  it("gives an administrator every project and app", async () => {
    const scope = await permissionGrantDAO.getAdminGrantWithPermissions();
    expect(Object.keys(scope.projects)).toContain(projectId);
    expect(Object.keys(scope.projects)).toContain(otherProjectId);
    expect(writable(scope)).toEqual(Object.keys(scope.projects));
    expect(scope.canWrite).toBe(true);
  });
});

describe("Permission cache invalidation race", () => {
  it("ignores a scope computed before an invalidation but written after it", async () => {
    const user = {
      id: `race-${crypto.randomUUID()}`,
      groups: new Set(["admin"]),
      isAdmin: true,
    };
    const empty = { canWrite: true, admitted: true, projects: {}, apps: {} };
    let release!: () => void;
    const spy = spyOn(
      permissionGrantDAO,
      "getAdminGrantWithPermissions",
    ).mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve(empty))),
    );
    const slow = projectsAndAppsPermissions(user);
    await Bun.sleep(50);
    await projectDAO.create({ name: "Race" });
    await invalidatePermissions();
    release();
    await slow;
    spy.mockRestore();
    const perms = await projectsAndAppsPermissions(user);
    expect(Object.keys(perms.projects).length).toBeGreaterThan(0);
  });
});
