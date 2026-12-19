import { db } from "db";
import { sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";

// A scope query can also be embedded in the statement that uses it.
export const appScope = (identityId: string, groups: string[], appId: string) =>
  db
    .select({
      projectId: sql<string>`a.project_id`.as("project_id"),
      writable: sql<boolean>`bool_or(s.can_write)`.as("writable"),
    })
    .from(
      sql`active_apps a cross join lateral (
        select g.can_write from permission_grants g
          join permission_grants_projects l
            on l.permission_grant_id = g.id and l.project_id = a.project_id
          where g.identity_id = ${identityId} and g.is_enabled
        union all
        select r.can_write from permission_rules r
          join permission_rules_projects l
            on l.permission_rule_id = r.id and l.project_id = a.project_id
          where r."group" = any(${sql.param(groups)}::text[]) and r.is_enabled
      ) s
      where a.id = ${appId} and exists (select 1 from active_projects p where p.id = a.project_id)`,
    )
    .groupBy(sql`a.project_id`);

// What a user reaches: the projects linked to their enabled grant (by
// identity) and to the enabled rules of their groups (the admin group has a
// rule like any other, see adminRuleId). Each query finds those sources
// itself, however many there are, and walks only their links: a grant's in
// permission_grants_projects, a rule's in permission_rules_projects.
export const scopeDAO = {
  /** Whether the user reaches the project, and whether they can write it. */
  check: (identityId: string, groups: string[], projectId: string) =>
    db
      .select({ writable: sql<boolean>`bool_or(s.can_write)` })
      .from(
        sql`(
          select g.can_write from permission_grants g
            join permission_grants_projects l
              on l.permission_grant_id = g.id and l.project_id = ${projectId}
            where g.identity_id = ${identityId} and g.is_enabled
          union all
          select r.can_write from permission_rules r
            join permission_rules_projects l
              on l.permission_rule_id = r.id and l.project_id = ${projectId}
            where r."group" = any(${sql.param(groups)}::text[]) and r.is_enabled
        ) s`,
      )
      .having(sql`count(*) > 0 and exists (select 1 from active_projects p where p.id = ${projectId}::uuid)`)
      .then(([row]) => row),

  /** The app's project, if the user reaches it, and whether they can write it. */
  app: (identityId: string, groups: string[], appId: string) =>
    appScope(identityId, groups, appId).then(([row]) => row),

  /**
   * A page of the projects the user reaches, newest first, as a CTE of
   * `(projectId, writable)` for a project query to join. Each source reads at
   * most a page of its own links from the (source, project) index, so a page
   * costs sources × limit index entries, whatever the number of projects.
   */
  page: (
    identityId: string,
    groups: string[],
    page: { cursor?: string; limit?: number },
  ) => {
    const limit = cursorLimit(page.limit);
    const before = sql`coalesce(${page.cursor ?? null}::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff')`;
    return db.$with("scope").as(
      db
        .select({
          projectId: sql<string>`s.project_id`.as("project_id"),
          writable: sql<boolean>`bool_or(s.can_write)`.as("writable"),
        })
        .from(
          sql`(
            select l.project_id, g.can_write from permission_grants g
              cross join lateral (
                select project_id from permission_grants_projects
                where permission_grant_id = g.id and project_id < ${before}
                  and exists (select 1 from active_projects p where p.id = permission_grants_projects.project_id)
                order by project_id desc limit ${limit}
              ) l
              where g.identity_id = ${identityId} and g.is_enabled
            union all
            select l.project_id, r.can_write from permission_rules r
              cross join lateral (
                select project_id from permission_rules_projects
                where permission_rule_id = r.id and project_id < ${before}
                  and exists (select 1 from active_projects p where p.id = permission_rules_projects.project_id)
                order by project_id desc limit ${limit}
              ) l
              where r."group" = any(${sql.param(groups)}::text[]) and r.is_enabled
          ) s`,
        )
        .groupBy(sql`s.project_id`)
        .orderBy(sql`s.project_id desc`)
        .limit(limit),
    );
  },
};

export type Scope = ReturnType<typeof scopeDAO.page>;
