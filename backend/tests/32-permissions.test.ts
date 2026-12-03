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
import { accessDAO, type Access } from "db/dao/permissions/access";
import { db } from "db";
import { permissionRules } from "db/schema/permissions";
import { projectDAO } from "db/dao/projects";
import { oidcProvider } from "e2e/oidc-provider";
import { redis } from "bun";
import { appProject } from "../routes/apps";
import { keys } from "../cache";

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
  await accessDAO.refresh({ groups: [group] });
  return rule!.id;
}

const writable = (scope: Access | undefined) =>
  Object.keys(scope ?? {}).filter((id) => scope![id]);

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

    const both = await accessDAO.read("group-user", [teamA, teamB]);
    expect(new Set(Object.keys(both!))).toEqual(
      new Set([projectId, otherProjectId]),
    );
    const one = await accessDAO.read("group-user", [teamA]);
    expect(Object.keys(one!)).toEqual([projectId]);
  });

  it("returns empty when nothing matches", async () => {
    const scope = await accessDAO.read("nobody", ["unknown"]);
    expect(scope).toBeUndefined();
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

    const scope = await accessDAO.read(disabledGrant.identityId, [
      "disabled-team",
    ]);
    expect(scope).toBeUndefined();

    // Enabling both brings their scopes back.
    await permissionRuleDAO.update(disabledRule.id, {
      isEnabled: true,
    });
    await permissionGrantDAO.update(disabledGrant.id, {
      isEnabled: true,
    });
    const enabled = await accessDAO.read(disabledGrant.identityId, [
      "disabled-team",
    ]);
    expect(new Set(Object.keys(enabled!))).toEqual(
      new Set([projectId, otherProjectId]),
    );
    // Neither link grants write, so nothing is writable.
    expect(writable(enabled)).toEqual([]);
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

    const scope = await accessDAO.read(identity, ["writers"]);
    expect(new Set(writable(scope))).toEqual(
      new Set([projectId, otherProjectId]),
    );

    await permissionRuleDAO.update(rule.id, { canWrite: false });
    await permissionGrantDAO.update(grant.id, { canWrite: false });
    const readOnly = await accessDAO.read(identity, ["writers"]);
    expect(writable(readOnly)).toEqual([]);
    // Read scope survives the write removal.
    expect(new Set(Object.keys(readOnly!))).toEqual(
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

    const scope = await accessDAO.read(identity, [group]);
    // Readable everywhere linked, writable only where a write link exists.
    expect(new Set(Object.keys(scope!))).toEqual(
      new Set([projectId, otherProjectId]),
    );
    expect(writable(scope)).toEqual([otherProjectId]);
  });

  it("requires canWrite for mutating requests", async () => {
    const group = `readonly-${uniq()}`;
    await createGroupRule(group);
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

  it("rebuilds every key from the database when Redis lost them", async () => {
    const group = `rebuilt-${uniq()}`;
    await createGroupRule(group);
    await redis.flushdb();
    expect(await accessDAO.read(`rebuilt-${uniq()}`, [group])).toEqual({});
  });

  it("rebuilds again once the ready markers expire", async () => {
    await redis.flushdb();
    const group = `expiring-${uniq()}`;
    await createGroupRule(group);
    await accessDAO.read(`expiring-${uniq()}`, [group]);
    await expect(
      appProject({ params: { appId: crypto.randomUUID() } }),
    ).rejects.toMatchObject({ code: 404 });
    const ttl = (key: string) => redis.send("TTL", [key]) as Promise<number>;
    expect(await ttl(keys.access.ready)).toBeWithin(1, 301);
    expect(await ttl(keys.access.group(group))).toBeGreaterThan(300);
    expect(await ttl(keys.apps.projects)).toBeWithin(1, 301);
  });
});
