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

  // Every project and app, all writable: the scope behind the admin group.
  adminScope: async () => {
    const [projectRows, appRows] = await Promise.all([
      db.select({ id: projects.id }).from(projects),
      db.select({ id: apps.id, projectId: apps.projectId }).from(apps),
    ]);
    return {
      projects: projectRows.map(({ id }) => ({ id, writable: true })),
      apps: appRows.map((app) => ({ ...app, writable: true })),
    };
  },

  // The projects (and their apps) granted to an identity directly or through
  // its groups; a project is writable when any link to it can write.
  scope: async (identityId: string, userGroups: string[]) => {
    const [grantLinks, ruleLinks] = await Promise.all([
      db
        .select({
          projectId: permissionsGrantsProjects.projectId,
          canWrite: permissionGrants.canWrite,
        })
        .from(permissionGrants)
        .innerJoin(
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
            .innerJoin(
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
    const writable = new Map<string, boolean>();
    for (const { projectId, canWrite } of [...grantLinks, ...ruleLinks])
      writable.set(projectId, writable.get(projectId) || canWrite);
    const appRows =
      writable.size > 0
        ? await db
            .select({ id: apps.id, projectId: apps.projectId })
            .from(apps)
            .where(inArray(apps.projectId, [...writable.keys()]))
        : [];
    return {
      projects: [...writable].map(([id, canWrite]) => ({
        id,
        writable: canWrite,
      })),
      apps: appRows.map((app) => ({
        ...app,
        writable: writable.get(app.projectId)!,
      })),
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
