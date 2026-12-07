import { db, type DbConn } from "db";
import { projects } from "db/schema/project";
import {
  permissionGrantPublicFields,
  permissionGrants,
  permissionsGrantsProjects,
  type PermissionGrantInsert,
} from "db/schema/permissions";
import { desc, eq, inArray, lt } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

async function projectsByGrant(
  grantIds: string[],
  conn: DbConn = db,
): Promise<Map<string, { id: string; name: string }[]>> {
  const byGrant = new Map<string, { id: string; name: string }[]>();
  if (grantIds.length === 0) return byGrant;
  for (const row of await conn
    .select({
      grantId: permissionsGrantsProjects.permissionGrantId,
      project: { id: projects.id, name: projects.name },
    })
    .from(permissionsGrantsProjects)
    .innerJoin(projects, eq(projects.id, permissionsGrantsProjects.projectId))
    .where(inArray(permissionsGrantsProjects.permissionGrantId, grantIds))) {
    const list = byGrant.get(row.grantId);
    if (list) list.push(row.project);
    else byGrant.set(row.grantId, [row.project]);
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

    const linked = await projectsByGrant(data.map((row) => row.id));
    return data.map((row) => ({
      ...row,
      projects: linked.get(row.id) ?? [],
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
            projectIds ??
            ((await projectsByGrant([id], tx)).get(id) ?? []).map(
              ({ id }) => id,
            ),
        }
      );
    }),

  delete: async (id: string) =>
    db.transaction(async (tx) => {
      await tx
        .delete(permissionsGrantsProjects)
        .where(eq(permissionsGrantsProjects.permissionGrantId, id));
      await tx.delete(permissionGrants).where(eq(permissionGrants.id, id));
    }),
};
