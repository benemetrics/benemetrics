import { db, type DbConn } from "db";
import {
  permissionGrantPublicFields,
  permissionGrants,
  permissionsGrantsProjects,
  type PermissionGrantInsert,
} from "db/schema/permissions";
import { desc, eq, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";
import { accessDAO } from "./access";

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
  create: async (input: PermissionGrantInsert & { projectIds?: string[] }) => {
    const created = await db.transaction(async (tx) => {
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
    });
    await accessDAO.refresh({ identities: [created.identityId] });
    return created;
  },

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
  ) => {
    const updated = await db.transaction(async (tx) => {
      const { projectIds, ...values } = data;
      const [row] = await tx
        .update(permissionGrants)
        .set({
          ...values,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(permissionGrants.id, id))
        .returning({
          ...permissionGrantPublicFields,
          oldIdentityId: sql<string>`old.identity_id`,
        });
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
    });
    if (!updated) return;
    const { oldIdentityId, ...grant } = updated;
    await accessDAO.refresh({
      identities: [...new Set([oldIdentityId, grant.identityId])],
    });
    return grant;
  },

  delete: async (id: string) => {
    const identities = await db.transaction(async (tx) => {
      await tx
        .delete(permissionsGrantsProjects)
        .where(eq(permissionsGrantsProjects.permissionGrantId, id));
      return tx
        .delete(permissionGrants)
        .where(eq(permissionGrants.id, id))
        .returning({ identityId: permissionGrants.identityId });
    });
    await accessDAO.refresh({
      identities: identities.map(({ identityId }) => identityId),
    });
  },
};
