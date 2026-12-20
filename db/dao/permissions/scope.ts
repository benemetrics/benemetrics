import { db } from "db";
import { activeApps } from "db/schema/apps";
import { activeProjects } from "db/schema/project";
import {
  permissionGrants,
  permissionRules,
  permissionsGrantsProjects,
  permissionsRulesProjects,
} from "db/schema/permissions";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import { cursorLimit } from "../cursor";

// A scope query can also be embedded in the statement that uses it.
export const appScope = (identityId: string, groups: string[], appId: string) => {
  const app = db.$with("app").as(
    db
      .select({ projectId: activeApps.projectId })
      .from(activeApps)
      .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
      .where(eq(activeApps.id, appId)),
  );
  const reach = unionAll(
    db
      .select({ projectId: app.projectId, canWrite: permissionGrants.canWrite })
      .from(app)
      .innerJoin(permissionsGrantsProjects, eq(permissionsGrantsProjects.projectId, app.projectId))
      .innerJoin(
        permissionGrants,
        and(
          eq(permissionGrants.id, permissionsGrantsProjects.permissionGrantId),
          eq(permissionGrants.identityId, identityId),
          eq(permissionGrants.isEnabled, true),
        ),
      ),
    db
      .select({ projectId: app.projectId, canWrite: permissionRules.canWrite })
      .from(app)
      .innerJoin(permissionsRulesProjects, eq(permissionsRulesProjects.projectId, app.projectId))
      .innerJoin(
        permissionRules,
        and(
          eq(permissionRules.id, permissionsRulesProjects.permissionRuleId),
          eq(permissionRules.group, sql`any(${sql.param(groups)}::text[])`),
          eq(permissionRules.isEnabled, true),
        ),
      ),
  ).as("reach");
  return db
    .with(app)
    .select({
      projectId: reach.projectId,
      writable: sql<boolean>`bool_or(${reach.canWrite})`.as("writable"),
    })
    .from(reach)
    .groupBy(reach.projectId);
};

// What a user reaches: the projects linked to their enabled grant (by
// identity) and to the enabled rules of their groups (the admin group has a
// rule like any other, see adminRuleId). Each query finds those sources
// itself, however many there are, and walks only their links: a grant's in
// permission_grants_projects, a rule's in permission_rules_projects.
export const scopeDAO = {
  /** Whether the user reaches the project, and whether they can write it. */
  check: (identityId: string, groups: string[], projectId: string) => {
    const project = db.$with("project").as(
      db.select({ id: activeProjects.id }).from(activeProjects).where(eq(activeProjects.id, projectId)),
    );
    const reach = unionAll(
      db
        .select({ projectId: project.id, canWrite: permissionGrants.canWrite })
        .from(project)
        .innerJoin(permissionsGrantsProjects, eq(permissionsGrantsProjects.projectId, project.id))
        .innerJoin(
          permissionGrants,
          and(
            eq(permissionGrants.id, permissionsGrantsProjects.permissionGrantId),
            eq(permissionGrants.identityId, identityId),
            eq(permissionGrants.isEnabled, true),
          ),
        ),
      db
        .select({ projectId: project.id, canWrite: permissionRules.canWrite })
        .from(project)
        .innerJoin(permissionsRulesProjects, eq(permissionsRulesProjects.projectId, project.id))
        .innerJoin(
          permissionRules,
          and(
            eq(permissionRules.id, permissionsRulesProjects.permissionRuleId),
            eq(permissionRules.group, sql`any(${sql.param(groups)}::text[])`),
            eq(permissionRules.isEnabled, true),
          ),
        ),
    ).as("reach");
    return db
      .with(project)
      .select({ writable: sql<boolean>`bool_or(${reach.canWrite})` })
      .from(reach)
      .groupBy(reach.projectId)
      .then(([row]) => row);
  },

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
    const before = page.cursor ?? "ffffffff-ffff-ffff-ffff-ffffffffffff";
    const grantLinks = db
      .select({ projectId: permissionsGrantsProjects.projectId })
      .from(permissionsGrantsProjects)
      .innerJoin(activeProjects, eq(activeProjects.id, permissionsGrantsProjects.projectId))
      .where(
        and(
          eq(permissionsGrantsProjects.permissionGrantId, permissionGrants.id),
          lt(permissionsGrantsProjects.projectId, before),
        ),
      )
      .orderBy(desc(permissionsGrantsProjects.projectId))
      .limit(limit)
      .as("l");
    const ruleLinks = db
      .select({ projectId: permissionsRulesProjects.projectId })
      .from(permissionsRulesProjects)
      .innerJoin(activeProjects, eq(activeProjects.id, permissionsRulesProjects.projectId))
      .where(
        and(
          eq(permissionsRulesProjects.permissionRuleId, permissionRules.id),
          lt(permissionsRulesProjects.projectId, before),
        ),
      )
      .orderBy(desc(permissionsRulesProjects.projectId))
      .limit(limit)
      .as("l");
    const reach = unionAll(
      db
        .select({ projectId: grantLinks.projectId, canWrite: permissionGrants.canWrite })
        .from(permissionGrants)
        .crossJoinLateral(grantLinks)
        .where(and(eq(permissionGrants.identityId, identityId), eq(permissionGrants.isEnabled, true))),
      db
        .select({ projectId: ruleLinks.projectId, canWrite: permissionRules.canWrite })
        .from(permissionRules)
        .crossJoinLateral(ruleLinks)
        .where(
          and(
            eq(permissionRules.group, sql`any(${sql.param(groups)}::text[])`),
            eq(permissionRules.isEnabled, true),
          ),
        ),
    ).as("reach");
    return db.$with("scope").as(
      db
        .select({
          projectId: reach.projectId,
          writable: sql<boolean>`bool_or(${reach.canWrite})`.as("writable"),
        })
        .from(reach)
        .groupBy(reach.projectId)
        .orderBy(desc(reach.projectId))
        .limit(limit),
    );
  },
};

export type Scope = ReturnType<typeof scopeDAO.page>;
