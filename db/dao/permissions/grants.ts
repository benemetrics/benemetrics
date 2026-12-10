import { db } from "db";
import {
  permissionGrantPublicFields,
  permissionGrants,
  permissionsGrantsProjects,
  type PermissionGrantInsert,
} from "db/schema/permissions";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { projects } from "db/schema/project";
import { cursorLimit } from "../cursor";
import { requiredRow, whereNotNull } from "db/utils";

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
      .then((rows) => ({ ...requiredRow(rows[0]), projectIds }));
  },

  /**
   * Every grant whose identity starts with `prefix` (case-insensitive; empty
   * matches all), in identity order, a page at a time from the search
   * index; the cursor is the last row's id and identity. A range of the
   * index, as for the project search (projectDAO.search). Each row carries
   * its number of links and its first 8 linked projects named, in
   * link-index order (project id). Raw names in the subqueries: Drizzle
   * drops table names from columns in a single-table select, which makes
   * correlated references ambiguous.
   */
  search: (
    prefix: string,
    page: { cursor?: string; cursorIdentity?: string; limit?: number },
  ) =>
    db
      .select({
        ...permissionGrantPublicFields,
        projectCount: sql<number>`(select count(*)::int from permission_grants_projects l
          where l.permission_grant_id = permission_grants.id and exists (select 1 from projects p where p.id = l.project_id and p.active))`,
        projects: sql<{ id: string; name: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.id)
          from (
            select l.project_id from permission_grants_projects l
            where l.permission_grant_id = permission_grants.id
              and exists (select 1 from projects p where p.id = l.project_id and p.active)
            order by l.project_id limit 8
          ) l
          join projects p on p.id = l.project_id
        ), '[]'::jsonb)`,
      })
      .from(permissionGrants)
      .where(
        sql`(lower(${permissionGrants.identityId}) collate "C", ${permissionGrants.id})
            > (greatest(lower(${prefix}) collate "C", lower(${page.cursorIdentity ?? ""}) collate "C"),
               ${page.cursor ?? "00000000-0000-0000-0000-000000000000"}::uuid)
          and lower(${permissionGrants.identityId}) collate "C" < lower(${prefix}) || chr(1114111)`,
      )
      .orderBy(
        sql`lower(${permissionGrants.identityId}) collate "C"`,
        permissionGrants.id,
      )
      .limit(cursorLimit(page.limit)),

  // One grant as the search shows it, to refresh it after a change.
  findById: (id: string) =>
    db
      .select({
        ...permissionGrantPublicFields,
        projectCount: sql<number>`(select count(*)::int from permission_grants_projects l
          where l.permission_grant_id = permission_grants.id and exists (select 1 from projects p where p.id = l.project_id and p.active))`,
        projects: sql<{ id: string; name: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.id)
          from (
            select l.project_id from permission_grants_projects l
            where l.permission_grant_id = permission_grants.id
              and exists (select 1 from projects p where p.id = l.project_id and p.active)
            order by l.project_id limit 8
          ) l
          join projects p on p.id = l.project_id
        ), '[]'::jsonb)`,
      })
      .from(permissionGrants)
      .where(eq(permissionGrants.id, id))
      .then(([row]) => row),

  // A page of the grant's linked projects, in link-index order (project
  // id), after the cursor.
  projects: (id: string, options?: { cursor?: string; limit?: number }) =>
    db
      .select({ id: projects.id, name: projects.name })
      .from(permissionsGrantsProjects)
      .innerJoin(projects, and(eq(projects.id, permissionsGrantsProjects.projectId), eq(projects.active, true)))
      .where(
        and(
          eq(permissionsGrantsProjects.permissionGrantId, id),
          whereNotNull(
            gt,
            permissionsGrantsProjects.projectId,
            options?.cursor,
          ),
        ),
      )
      .orderBy(asc(permissionsGrantsProjects.projectId))
      .limit(cursorLimit(options?.limit)),

  // One statement: the row, the links it removes and the ones it adds
  // (already there: kept). A change, not the whole list, so a grant can
  // link any number of projects. A project in both lists is removed.
  // Undefined fields are left as they are. An unknown grant changes nothing.
  update: (
    id: string,
    data: Partial<PermissionGrantInsert> & {
      addProjectIds?: string[];
      removeProjectIds?: string[];
    },
  ) => {
    const { addProjectIds = [], removeProjectIds = [], ...values } = data;
    const added = addProjectIds.filter(
      (projectId) => !removeProjectIds.includes(projectId),
    );
    const grant = db.$with("saved").as(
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
              sql`${permissionsGrantsProjects.projectId} = any(${sql.param(removeProjectIds)}::uuid[])`,
            ),
          ),
      );
    const links = db.$with("links").as(
      db
        .insert(permissionsGrantsProjects)
        .select(
          db
            .select({
              permissionGrantId: sql<string>`${grant.id}`.as(
                "permission_grant_id",
              ),
              projectId: sql<string>`unnest(${sql.param(added)}::uuid[])`.as(
                "project_id",
              ),
            })
            .from(grant),
        )
        .onConflictDoNothing(),
    );
    return db
      .with(grant, dropped, links)
      .select()
      .from(grant)
      .then(([row]) => row);
  },

  // The links cascade with the grant.
  delete: (id: string) =>
    db.delete(permissionGrants).where(eq(permissionGrants.id, id)),
};
