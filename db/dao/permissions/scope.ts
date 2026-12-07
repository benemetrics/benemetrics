import { db } from "db";
import { permissionGrants, permissionRules } from "db/schema/permissions";
import { and, eq, sql } from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";

/** A grant or rule that reaches a user, and whether it can write. */
export type Source = { id: string; canWrite: boolean };

// Access is resolved in two steps. First the user's sources: their grant and
// the rules of their groups (the admin group has a rule like any other, see
// adminRuleId). Then the projects those sources link to, read from the two
// link tables only. A source's links sit in one of the two tables; the probe
// of the other finds nothing.
export const scopeDAO = {
  sources: (identityId: string, groups: string[]): Promise<Source[]> =>
    db
      .select({ id: permissionGrants.id, canWrite: permissionGrants.canWrite })
      .from(permissionGrants)
      .where(
        and(
          eq(permissionGrants.identityId, identityId),
          eq(permissionGrants.isEnabled, true),
        ),
      )
      .unionAll(
        db
          .select({ id: permissionRules.id, canWrite: permissionRules.canWrite })
          .from(permissionRules)
          .where(
            and(
              sql`${permissionRules.group} = any(${sql.param(groups)}::text[])`,
              eq(permissionRules.isEnabled, true),
            ),
          ),
      )
      .limit(MAX_LIMIT),

  /** Whether the sources reach the project, and whether one can write it. */
  check: (sources: Source[], projectId: string) =>
    db
      .select({ writable: sql<boolean>`bool_or(s.can_write)` })
      .from(
        sql`unnest(${sql.param(sources.map(({ id }) => id))}::uuid[], ${sql.param(sources.map(({ canWrite }) => canWrite))}::boolean[]) s(id, can_write)
        where exists (select 1 from permission_grants_projects l where l.permission_grant_id = s.id and l.project_id = ${projectId})
           or exists (select 1 from permission_rules_projects l where l.permission_rule_id = s.id and l.project_id = ${projectId})`,
      )
      .having(sql`count(*) > 0`)
      .then(([row]) => row),

  /** The app's project, if the sources reach it, and whether one can write it. */
  app: (sources: Source[], appId: string) =>
    db
      .select({
        projectId: sql<string>`a.project_id`,
        writable: sql<boolean>`bool_or(s.can_write)`,
      })
      .from(
        sql`apps a cross join unnest(${sql.param(sources.map(({ id }) => id))}::uuid[], ${sql.param(sources.map(({ canWrite }) => canWrite))}::boolean[]) s(id, can_write)
        where a.id = ${appId}
          and (exists (select 1 from permission_grants_projects l where l.permission_grant_id = s.id and l.project_id = a.project_id)
            or exists (select 1 from permission_rules_projects l where l.permission_rule_id = s.id and l.project_id = a.project_id))`,
      )
      .groupBy(sql`a.project_id`)
      .then(([row]) => row),

  /**
   * A page of the projects the sources reach, newest first, as a CTE of
   * `(projectId, writable)` for a project query to join. Each source reads at
   * most a page of its own links from the (source, project) index, so a page
   * costs sources × limit index entries, whatever the number of projects.
   */
  page: (sources: Source[], page: { cursor?: string; limit?: number }) => {
    const limit = cursorLimit(page.limit);
    const before = sql`coalesce(${page.cursor ?? null}::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff')`;
    return db.$with("scope").as(
      db
        .select({
          projectId: sql<string>`l.project_id`.as("project_id"),
          writable: sql<boolean>`bool_or(s.can_write)`.as("writable"),
        })
        .from(
          sql`unnest(${sql.param(sources.map(({ id }) => id))}::uuid[], ${sql.param(sources.map(({ canWrite }) => canWrite))}::boolean[]) s(id, can_write) cross join lateral (
            (select project_id from permission_grants_projects
              where permission_grant_id = s.id and project_id < ${before}
              order by project_id desc limit ${limit})
            union all
            (select project_id from permission_rules_projects
              where permission_rule_id = s.id and project_id < ${before}
              order by project_id desc limit ${limit})
          ) l`,
        )
        .groupBy(sql`l.project_id`)
        .orderBy(sql`l.project_id desc`)
        .limit(limit),
    );
  },
};

export type Scope = ReturnType<typeof scopeDAO.page>;
