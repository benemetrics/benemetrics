import { db } from "db";
import {
  projects,
  type ProjectInsert,
  projectPublicFields,
} from "db/schema/project";
import { apps, appKeyFields, type AppKeys } from "db/schema/apps";
import {
  adminRuleId,
  permissionsGrantsProjects,
  permissionsRulesProjects,
} from "db/schema/permissions";
import { eq, desc, inArray, sql } from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { one } from "db/utils";
import type { Scope } from "../permissions/scope";

export const projectDAO = {
  create: (data: ProjectInsert) => {
    const project = db
      .$with("project")
      .as(db.insert(projects).values(data).returning(projectPublicFields));
    // Linked to the admin rule in the same statement, so admins reach the
    // new project like any other linked project.
    const adminLink = db.$with("admin_link").as(
      db.insert(permissionsRulesProjects).select(
        db
          .select({
            permissionRuleId: sql<string>`${adminRuleId}::uuid`.as(
              "permission_rule_id",
            ),
            projectId: sql<string>`${project.id}`.as("project_id"),
          })
          .from(project),
      ),
    );
    return db.with(project, adminLink).select().from(project).then(one);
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
          .innerJoin(apps, eq(apps.projectId, sourceId)),
      ),
    );
    // Linked to the admin rule in the same statement, so admins reach the
    // new project like any other linked project.
    const adminLink = db.$with("admin_link").as(
      db.insert(permissionsRulesProjects).select(
        db
          .select({
            permissionRuleId: sql<string>`${adminRuleId}::uuid`.as(
              "permission_rule_id",
            ),
            projectId: sql<string>`${project.id}`.as("project_id"),
          })
          .from(project),
      ),
    );
    return db
      .with(project, copies, adminLink)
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

  /**
   * The projects page: the scope's page of projects, each with its app
   * count, its unresolved issues and the names of its first 8 apps (a
   * project holds any number). The subqueries alias their tables: Drizzle
   * drops table names from columns in a single-table select, which makes
   * correlated references ambiguous.
   */
  overviews: (scope: Scope) =>
    db
      .with(scope)
      .select({
        ...projectPublicFields,
        appCount: sql<number>`(select count(*)::int from apps a where a.project_id = projects.id)`,
        // Counted up to 1000 (shown as "1,000+").
        openIssues: sql<number>`(select count(*)::int from (select 1 from apps a join issues i on i.app_id = a.id
          where a.project_id = projects.id and i.status = 'unresolved' limit 1000) i)`,
        apps: sql<{ id: string; name: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name) order by a.id)
          from (select id, name from apps where project_id = projects.id order by id limit 8) a
        ), '[]'::jsonb)`,
        canWrite: scope.writable,
      })
      .from(scope)
      .innerJoin(projects, eq(projects.id, scope.projectId))
      .orderBy(desc(projects.id))
      .limit(MAX_LIMIT),

  /**
   * Every project whose name starts with `prefix` (case-insensitive; empty
   * matches all), in name order, a page at a time from the search index.
   * The cursor is the last row's id and name. The prefix is a range of the
   * index, not a `^@` filter: a cached generic plan cannot turn `^@ $1` into
   * index bounds and filters the whole index instead. The scan starts at the
   * greater of the prefix and the cursor (one row comparison, so btree seeks
   * straight to it) and ends below the prefix followed by the highest code
   * point. Without a cursor it starts at the prefix (names are never empty).
   * With a `source` (a rule or grant id), each row says whether it links the
   * project, so a picker shows every link checked, not only the 200 its
   * list names. A source's links sit in one of the two tables; the probe of
   * the other finds nothing. The probes name `projects.id` raw: Drizzle
   * drops table names in a single-table select, and a bare `id` would be
   * the link table's own.
   */
  search: (
    prefix: string,
    page: {
      cursor?: string;
      cursorName?: string;
      limit?: number;
      source?: string;
    },
  ) =>
    db
      .select({
        id: projects.id,
        name: projects.name,
        ...(page.source && {
          linked: sql<boolean>`(
            exists (select 1 from permission_rules_projects l
                     where l.permission_rule_id = ${page.source} and l.project_id = projects.id)
            or exists (select 1 from permission_grants_projects l
                     where l.permission_grant_id = ${page.source} and l.project_id = projects.id))`,
        }),
      })
      .from(projects)
      .where(
        sql`(lower(${projects.name}) collate "C", ${projects.id})
            > (greatest(lower(${prefix}) collate "C", lower(${page.cursorName ?? ""}) collate "C"),
               ${page.cursor ?? "00000000-0000-0000-0000-000000000000"}::uuid)
          and lower(${projects.name}) collate "C" < lower(${prefix}) || chr(1114111)`,
      )
      .orderBy(sql`lower(${projects.name}) collate "C"`, projects.id)
      .limit(cursorLimit(page.limit)),

  /**
   * A project's page: its app count, unresolved issues and flag count; its
   * apps come a page at a time (appDAO.overviews).
   */
  overview: (id: string) =>
    db
      .select({
        ...projectPublicFields,
        appCount: sql<number>`(select count(*)::int from apps a where a.project_id = projects.id)`,
        // Counted up to 1000 (shown as "1,000+").
        openIssues: sql<number>`(select count(*)::int from (select 1 from apps a join issues i on i.app_id = a.id
          where a.project_id = projects.id and i.status = 'unresolved' limit 1000) i)`,
        flags: sql<number>`(select count(*)::int from feature_flags f where f.project_id = projects.id)`,
      })
      .from(projects)
      .where(eq(projects.id, id))
      .limit(1)
      .then(([row]) => row),

  // The project delete, step one (the route): every grant and rule link to
  // the project goes, admins' included, so nobody reaches it or its apps.
  // The links' tables hold one row per (source, project), so the delete is
  // bounded by the number of sources.
  unlink: (id: string) => {
    const rules = db
      .$with("rules")
      .as(
        db
          .delete(permissionsRulesProjects)
          .where(eq(permissionsRulesProjects.projectId, id)),
      );
    return db
      .with(rules)
      .delete(permissionsGrantsProjects)
      .where(eq(permissionsGrantsProjects.projectId, id));
  },

  // The project delete job: a page of the project's apps (up to 200),
  // returning their keys. The job repeats it until none are left;
  // `beforeCommit` queues their purges in the same transaction.
  deleteApps: (id: string, beforeCommit: (gone: AppKeys[]) => unknown) =>
    db.transaction(async (tx) => {
      const gone = await tx
        .delete(apps)
        .where(
          inArray(
            apps.id,
            tx
              .select({ id: apps.id })
              .from(apps)
              .where(eq(apps.projectId, id))
              .orderBy(apps.id)
              .limit(200),
          ),
        )
        .returning(appKeyFields);
      await beforeCommit(gone);
      return gone;
    }),

  // The project delete job, last: the project, once it has no apps. Apps do
  // not cascade, so one created after the last page fails the foreign key
  // and the job runs again. Flags, segments and channels cascade.
  delete: (id: string) => db.delete(projects).where(eq(projects.id, id)),
};
