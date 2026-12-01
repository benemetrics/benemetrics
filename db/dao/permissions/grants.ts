import { db, type DbConn } from "db";
import { apps } from "db/schema/apps";
import { projects } from "db/schema/project";
import {
  permissionGrantPublicFields,
  permissionGrants,
  permissionRules,
  permissionsRulesProjects,
  permissionsGrantsProjects,
  type PermissionGrantInsert,
} from "db/schema/permissions";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

async function projectsByGrant(
  grantIds: string[],
  conn: DbConn = db,
): Promise<Map<string, string[]>> {
  const byGrant = new Map<string, string[]>();
  if (grantIds.length === 0) return byGrant;
  for (const row of await conn
    .select({
      grantId: permissionsGrantsProjects.permissionGrantId,
      projectId: permissionsGrantsProjects.projectId,
    })
    .from(permissionsGrantsProjects)
    .where(inArray(permissionsGrantsProjects.permissionGrantId, grantIds))) {
    const list = byGrant.get(row.grantId);
    if (list) list.push(row.projectId);
    else byGrant.set(row.grantId, [row.projectId]);
  }
  return byGrant;
}

async function setProjects(
  grantId: string,
  projectIds: string[],
  conn: DbConn = db,
): Promise<void> {
  await conn
    .delete(permissionsGrantsProjects)
    .where(eq(permissionsGrantsProjects.permissionGrantId, grantId));
  if (projectIds.length === 0) return;
  await conn.insert(permissionsGrantsProjects).values(
    projectIds.map((projectId) => ({
      permissionGrantId: grantId,
      projectId,
    })),
  );
}

export const permissionGrantDAO = {
  create: async (input: PermissionGrantInsert & { projectIds?: string[] }) =>
    db.transaction(async (tx) => {
      const { projectIds, ...values } = input;
      const row = one(
        await tx
          .insert(permissionGrants)
          .values(values)
          .returning(permissionGrantPublicFields),
      );
      const ids = projectIds ?? [];
      await setProjects(row.id, ids, tx);
      return { ...row, projectIds: ids };
    }),

  list: async (options?: { cursor?: string; limit?: number }) => {
    const data = await db
      .select(permissionGrantPublicFields)
      .from(permissionGrants)
      .where(whereNotNull(lt, permissionGrants.id, options?.cursor))
      .orderBy(desc(permissionGrants.id))
      .limit(cursorLimit(options?.limit));

    const projects = await projectsByGrant(data.map((row) => row.id));
    return data.map((row) => ({
      ...row,
      projectIds: projects.get(row.id) ?? [],
    }));
  },

  update: async (
    id: string,
    data: Partial<PermissionGrantInsert> & { projectIds?: string[] },
  ) =>
    db.transaction(async (tx) => {
      const { projectIds, ...values } = data;
      const [row] = await tx
        .update(permissionGrants)
        .set({
          ...values,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(permissionGrants.id, id))
        .returning(permissionGrantPublicFields);
      if (row && projectIds !== undefined) {
        await setProjects(id, projectIds, tx);
      }
      return (
        row && {
          ...row,
          projectIds:
            projectIds ?? (await projectsByGrant([id], tx)).get(id) ?? [],
        }
      );
    }),

  getAdminGrantWithPermissions: async () => {
    const [uniqueProjectIds, appIds] = await Promise.all([
      db
        .select({ id: projects.id })
        .from(projects)
        .then((rows) => rows.map(({ id }) => id)),
      db
        .select({ id: apps.id })
        .from(apps)
        .then((rows) => rows.map(({ id }) => id)),
    ]);
    return {
      appIds,
      projectIds: uniqueProjectIds,
      writableProjectIds: uniqueProjectIds,
      writableAppIds: appIds,
      canWrite: true,
      admitted: true,
    };
  },

  getUserGrantWithPermissions: async (
    identityId: string,
    userGroups: string[],
  ) => {
    // Project links carry their own write flag, so readable and writable
    // scope come out of the same rows: no separate canWrite fan-out. Left
    // joins keep a grant or rule with no projects: it still admits its holder.
    const [grantLinks, ruleLinks] = await Promise.all([
      db
        .select({
          projectId: permissionsGrantsProjects.projectId,
          canWrite: permissionGrants.canWrite,
        })
        .from(permissionGrants)
        .leftJoin(
          permissionsGrantsProjects,
          eq(permissionsGrantsProjects.permissionGrantId, permissionGrants.id),
        )
        .where(
          and(
            eq(permissionGrants.identityId, identityId),
            eq(permissionGrants.isEnabled, true),
          ),
        ),
      userGroups.length > 0
        ? db
            .select({
              projectId: permissionsRulesProjects.projectId,
              canWrite: permissionRules.canWrite,
            })
            .from(permissionRules)
            .leftJoin(
              permissionsRulesProjects,
              eq(permissionsRulesProjects.permissionRuleId, permissionRules.id),
            )
            .where(
              and(
                inArray(permissionRules.group, userGroups),
                eq(permissionRules.isEnabled, true),
              ),
            )
        : Promise.resolve([]),
    ]);

    const links = [...grantLinks, ...ruleLinks].filter(
      (link): link is { projectId: string; canWrite: boolean } =>
        link.projectId !== null,
    );
    const uniqueProjectIds = [
      ...new Set(links.map(({ projectId }) => projectId)),
    ];
    const writableProjectIds = [
      ...new Set(
        links
          .filter(({ canWrite }) => canWrite)
          .map(({ projectId }) => projectId),
      ),
    ];
    const appRows =
      uniqueProjectIds.length > 0
        ? await db
            .select({ appId: apps.id, projectId: apps.projectId })
            .from(apps)
            .where(inArray(apps.projectId, uniqueProjectIds))
        : [];
    const writableProjects = new Set(writableProjectIds);
    return {
      appIds: appRows.map(({ appId }) => appId),
      projectIds: uniqueProjectIds,
      writableProjectIds,
      writableAppIds: appRows
        .filter(({ projectId }) => writableProjects.has(projectId))
        .map(({ appId }) => appId),
      canWrite: writableProjectIds.length > 0,
      admitted: grantLinks.length > 0 || ruleLinks.length > 0,
    };
  },

  delete: async (id: string) =>
    db.transaction(async (tx) => {
      await tx
        .delete(permissionsGrantsProjects)
        .where(eq(permissionsGrantsProjects.permissionGrantId, id));
      await tx.delete(permissionGrants).where(eq(permissionGrants.id, id));
    }),
};
