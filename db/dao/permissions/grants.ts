import { db } from "db";
import {
  permissionGrantPublicFields,
  permissionGrants,
  permissionsGrantsProjects,
  type PermissionGrantInsert,
} from "db/schema/permissions";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

export const permissionGrantDAO = {
  // The grant and its links in one statement; a missing project fails the
  // link's foreign key (409).
  create: (input: PermissionGrantInsert & { projectIds?: string[] }) => {
    const { projectIds = [], ...values } = input;
    const grant = db
      .$with("saved")
      .as(
        db
          .insert(permissionGrants)
          .values(values)
          .returning(permissionGrantPublicFields),
      );
    const links = db.$with("links").as(
      db.insert(permissionsGrantsProjects).select(
        db
          .select({
            permissionGrantId: sql<string>`${grant.id}`.as(
              "permission_grant_id",
            ),
            projectId: sql<string>`unnest(${sql.param(projectIds)}::uuid[])`.as(
              "project_id",
            ),
          })
          .from(grant),
      ),
    );
    return db
      .with(grant, links)
      .select()
      .from(grant)
      .then((rows) => ({ ...one(rows), projectIds }));
  },

  // A page of grants, each with its linked projects named (at most 200).
  // Raw names in the subquery: Drizzle drops table names from columns in a
  // single-table select, which makes correlated references ambiguous.
  list: (options?: { cursor?: string; limit?: number }) =>
    db
      .select({
        ...permissionGrantPublicFields,
        projects: sql<{ id: string; name: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name, p.id)
          from (
            select p.id, p.name from permission_grants_projects l
            join projects p on p.id = l.project_id
            where l.permission_grant_id = permission_grants.id
            order by p.name, p.id limit 200
          ) p
        ), '[]'::jsonb)`,
      })
      .from(permissionGrants)
      .where(whereNotNull(lt, permissionGrants.id, options?.cursor))
      .orderBy(desc(permissionGrants.id))
      .limit(cursorLimit(options?.limit)),

  // One statement: the row, then, when `projectIds` is given, the links it
  // drops and the ones it adds (links already there are kept). Undefined
  // fields are left as they are. An unknown grant changes nothing.
  update: (
    id: string,
    data: Partial<PermissionGrantInsert> & { projectIds?: string[] },
  ) => {
    const { projectIds = null, ...values } = data;
    const grant = db
      .$with("saved")
      .as(
        db
          .update(permissionGrants)
          // updatedAt is always set, so a patch of the projects alone still
          // returns the row the link writes hang off.
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(permissionGrants.id, id))
          .returning(permissionGrantPublicFields),
      );
    const dropped = db
      .$with("dropped")
      .as(
        db
          .delete(permissionsGrantsProjects)
          .where(
            and(
              inArray(
                permissionsGrantsProjects.permissionGrantId,
                db.select({ id: grant.id }).from(grant),
              ),
              sql`${permissionsGrantsProjects.projectId} <> all(${sql.param(projectIds)}::uuid[])`,
            ),
          ),
      );
    const added = db.$with("added").as(
      db
        .insert(permissionsGrantsProjects)
        .select(
          db
            .select({
              permissionGrantId: sql<string>`${grant.id}`.as(
                "permission_grant_id",
              ),
              projectId:
                sql<string>`unnest(${sql.param(projectIds)}::uuid[])`.as(
                  "project_id",
                ),
            })
            .from(grant),
        )
        .onConflictDoNothing(),
    );
    return db
      .with(grant, dropped, added)
      .select({
        id: grant.id,
        identityId: grant.identityId,
        label: grant.label,
        isEnabled: grant.isEnabled,
        canWrite: grant.canWrite,
        updatedAt: grant.updatedAt,
        // The links as written, or as they were when `projectIds` is absent.
        projectIds: sql<
          string[]
        >`coalesce(${sql.param(projectIds)}::uuid[], array(
          select l.project_id from permission_grants_projects l
          where l.permission_grant_id = "saved"."id" limit 200))`,
      })
      .from(grant)
      .then(([row]) => row);
  },

  // The links cascade with the grant.
  delete: (id: string) =>
    db.delete(permissionGrants).where(eq(permissionGrants.id, id)),
};
