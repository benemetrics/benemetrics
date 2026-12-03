import { redis } from "bun";
import { db } from "db";
import {
  permissionGrants,
  permissionRules,
  permissionsGrantsProjects,
  permissionsRulesProjects,
} from "db/schema/permissions";
import { and, eq, inArray, type SQL } from "drizzle-orm";

export type Access = Record<string, boolean>;

const grantRows = (where?: SQL) =>
  db
    .select({
      key: permissionGrants.identityId,
      projectId: permissionsGrantsProjects.projectId,
      canWrite: permissionGrants.canWrite,
    })
    .from(permissionGrants)
    .leftJoin(
      permissionsGrantsProjects,
      eq(permissionsGrantsProjects.permissionGrantId, permissionGrants.id),
    )
    .where(and(eq(permissionGrants.isEnabled, true), where));

const ruleRows = (where?: SQL) =>
  db
    .select({
      key: permissionRules.group,
      projectId: permissionsRulesProjects.projectId,
      canWrite: permissionRules.canWrite,
    })
    .from(permissionRules)
    .leftJoin(
      permissionsRulesProjects,
      eq(permissionsRulesProjects.permissionRuleId, permissionRules.id),
    )
    .where(and(eq(permissionRules.isEnabled, true), where));

function byKey(
  rows: { key: string; projectId: string | null; canWrite: boolean }[],
) {
  const access = new Map<string, Access>();
  for (const { key, projectId, canWrite } of rows) {
    const entry = access.get(key) ?? {};
    access.set(key, entry);
    if (projectId) entry[projectId] ||= canWrite;
  }
  return access;
}

function write(prefix: string, keys: string[], access: Map<string, Access>) {
  return keys.map((key) =>
    access.has(key)
      ? redis.send("SET", [
          `${prefix}${key}`,
          JSON.stringify(access.get(key)),
          "EX",
          "600",
        ])
      : redis.del(`${prefix}${key}`),
  );
}

let rebuilding: Promise<void> | undefined;

function rebuild() {
  return (rebuilding ??= (async () => {
    const [grants, rules] = await Promise.all([
      grantRows().then(byKey),
      ruleRows().then(byKey),
    ]);
    await Promise.all([
      ...write("access:user:", [...grants.keys()], grants),
      ...write("access:group:", [...rules.keys()], rules),
    ]);
    await redis.send("SET", ["permissions:ready", "1", "EX", "300"]);
  })().finally(() => (rebuilding = undefined)));
}

export const accessDAO = {
  read: async (
    identityId: string,
    groups: string[],
  ): Promise<Access | undefined> => {
    const [ready, ...entries] = (await redis.send("MGET", [
      "permissions:ready",
      `access:user:${identityId}`,
      ...groups.map((group) => `access:group:${group}`),
    ])) as (string | null)[];
    if (!ready) {
      await rebuild();
      return accessDAO.read(identityId, groups);
    }
    let merged: Access | undefined;
    for (const entry of entries) {
      if (!entry) continue;
      merged ??= {};
      for (const [projectId, writable] of Object.entries(
        JSON.parse(entry) as Access,
      ))
        merged[projectId] ||= writable;
    }
    return merged;
  },

  refresh: async ({
    identities = [],
    groups = [],
  }: {
    identities?: string[];
    groups?: string[];
  }) => {
    const [grants, rules] = await Promise.all([
      identities.length > 0
        ? grantRows(inArray(permissionGrants.identityId, identities)).then(
            byKey,
          )
        : new Map<string, Access>(),
      groups.length > 0
        ? ruleRows(inArray(permissionRules.group, groups)).then(byKey)
        : new Map<string, Access>(),
    ]);
    await Promise.all([
      ...write("access:user:", identities, grants),
      ...write("access:group:", groups, rules),
    ]);
  },
};
