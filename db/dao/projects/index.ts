import { db } from "db";
import {
  projects,
  type ProjectInsert,
  projectPublicFields,
} from "db/schema/project";
import { apps, appKeyFields, type AppKeys } from "db/schema/apps";
import { adminRuleId, permissionsRulesProjects } from "db/schema/permissions";
import { eq, desc, inArray, sql } from "drizzle-orm";
import { MAX_LIMIT } from "../cursor";
import { one } from "db/utils";
import type { Scope } from "../permissions/scope";

// A project's page: its apps, flag count and unresolved issues per app. A
// project holds at most 200 apps (app_count), and each list is capped at that.
// The subqueries alias their tables: Drizzle drops table names from columns in
// a single-table select, which makes correlated references ambiguous.
const overviewFields = {
  ...projectPublicFields,
  flags: sql<number>`(select count(*)::int from feature_flags f where f.project_id = projects.id)`,
  openIssues: sql<{ appId: string; count: number }[]>`coalesce((
    select jsonb_agg(jsonb_build_object('appId', counted.app_id, 'count', counted.count))
    from (
      select i.app_id, count(*)::int as count
      from issues i
      join apps a on a.id = i.app_id
      where a.project_id = projects.id and i.status = 'unresolved'
      group by i.app_id
      limit 200
    ) counted
  ), '[]'::jsonb)`,
  apps: sql<{ id: string; name: string; platform: string }[]>`coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'platform', a.platform) order by a.id)
    from (select id, name, platform from apps where project_id = projects.id order by id limit 200) a
  ), '[]'::jsonb)`,
};

// Every new project is linked to the admin rule in the statement that
// inserts it, so admins reach it like any other linked project.
const linkAdminRule = (project: { id: unknown }) =>
  db.$with("admin_link").as(
    db.insert(permissionsRulesProjects).select(
      db
        .select({
          permissionRuleId: sql<string>`${adminRuleId}::uuid`.as(
            "permission_rule_id",
          ),
          projectId: sql<string>`${project.id}`.as("project_id"),
        })
        .from(project as never),
    ),
  );

export const projectDAO = {
  create: (data: ProjectInsert) => {
    const project = db
      .$with("project")
      .as(db.insert(projects).values(data).returning(projectPublicFields));
    return db
      .with(project, linkAdminRule(project))
      .select()
      .from(project)
      .then(one);
  },

  duplicate: (
    sourceId: string,
    overrides: { name?: string; description?: string },
  ) => {
    const project = db.$with("project").as(
      db
        .insert(projects)
        .select(
          db
            .select({
              name: sql<string>`coalesce(${overrides.name ?? null}::text, left(${projects.name}, 193) || ' (copy)')`.as(
                "name",
              ),
              description:
                sql<string>`coalesce(${overrides.description ?? null}::text, ${projects.description})`.as(
                  "description",
                ),
              appCount: sql<number>`least(${projects.appCount}, 200)`.as(
                "app_count",
              ),
            })
            .from(projects)
            .where(eq(projects.id, sourceId)),
        )
        .returning(projectPublicFields),
    );
    const copies = db.$with("copies").as(
      db.insert(apps).select(
        db
          .select({
            projectId: sql<string>`${project.id}`.as("project_id"),
            name: apps.name,
            platform: apps.platform,
          })
          .from(project)
          .innerJoin(apps, eq(apps.projectId, sourceId))
          .orderBy(apps.id)
          .limit(200),
      ),
    );
    return db
      .with(project, copies, linkAdminRule(project))
      .select()
      .from(project)
      .then(([row]) => row);
  },

  findById: (id: string) =>
    db
      .select(projectPublicFields)
      .from(projects)
      .where(eq(projects.id, id))
      .limit(1)
      .then(([row]) => row),

  update: (
    id: string,
    data: Partial<Pick<ProjectInsert, "name" | "description">>,
  ) =>
    db
      .update(projects)
      .set(data)
      .where(eq(projects.id, id))
      .returning(projectPublicFields)
      .then(([row]) => row),

  /** The page of projects in the scope, with whether the caller can write each. */
  list: (scope: Scope) =>
    db
      .with(scope)
      .select({ ...projectPublicFields, canWrite: scope.writable })
      .from(scope)
      .innerJoin(projects, eq(projects.id, scope.projectId))
      .orderBy(desc(projects.id))
      .limit(MAX_LIMIT),

  /** The projects page: the scope's page of projects with their overview. */
  overviews: (scope: Scope) =>
    db
      .with(scope)
      .select({ ...overviewFields, canWrite: scope.writable })
      .from(scope)
      .innerJoin(projects, eq(projects.id, scope.projectId))
      .orderBy(desc(projects.id))
      .limit(MAX_LIMIT),

  /** A project's page. */
  overview: (id: string) =>
    db
      .select(overviewFields)
      .from(projects)
      .where(eq(projects.id, id))
      .limit(1)
      .then(([row]) => row),

  delete: async (
    id: string,
    beforeCommit: (gone: AppKeys[]) => unknown = () => {},
  ) => {
    return db.transaction(async (tx) => {
      // Locked first, so no app can be added between the two deletes. The
      // lock also makes an app create's app_count update wait, then miss.
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, id))
        .for("update");
      const gone = await tx
        .delete(apps)
        .where(
          inArray(
            apps.id,
            tx
              .select({ id: apps.id })
              .from(apps)
              .where(eq(apps.projectId, id))
              .limit(200),
          ),
        )
        .returning(appKeyFields);
      await tx.delete(projects).where(eq(projects.id, id));
      await beforeCommit(gone);
      return gone;
    });
  },
};
