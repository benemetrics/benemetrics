import { db } from "db";
import {
  projects,
  activeProjects,
  activeProjectPublicFields,
  type ProjectInsert,
  projectPublicFields,
} from "db/schema/project";
import { apps, activeApps } from "db/schema/apps";
import { adminRuleId, permissionsRulesProjects, permissionsGrantsProjects } from "db/schema/permissions";
import { and, eq, desc, gt, inArray, sql } from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { requiredRow, whereNotNull } from "db/utils";
import type { Scope } from "../permissions/scope";
import type { JobClaim } from "backend/jobs";
import { jobs } from "db/schema/jobs";
import { metricCards } from "db/schema/metric-cards";
import {
  defaultMetricCards,
  type CardFormat,
  type CardSummary,
} from "shared/metric-cards";

export const projectDAO = {
  create: (data: ProjectInsert) => {
    const project = db
      .$with("project")
      .as(db.insert(projects).values(data).returning(projectPublicFields));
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
      .with(project, adminLink)
      .select()
      .from(project)
      .then((rows) => requiredRow(rows[0]));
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
              name: sql<string>`coalesce(${overrides.name ?? null}::text, left(${activeProjects.name}, 193) || ' (copy)')`.as(
                "name",
              ),
              description:
                sql<string>`coalesce(${overrides.description ?? null}::text, ${activeProjects.description})`.as(
                  "description",
                ),
            })
            .from(activeProjects)
            .where(eq(activeProjects.id, sourceId))
            .for("share"),
        )
        .returning(projectPublicFields),
    );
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
    const job = db.$with("job").as(
      db.insert(jobs).select(
        db
          .select({
            name: sql<"project.duplicate">`'project.duplicate'`.as("name"),
            payload: sql<{
              sourceId: string;
              projectId: string;
            }>`jsonb_build_object('sourceId', ${sourceId}::uuid, 'projectId', ${project.id})`.as(
              "payload",
            ),
          })
          .from(project),
      ),
    );
    return db
      .with(project, adminLink, job)
      .select()
      .from(project)
      .then(([row]) => row);
  },

  /**
   * The duplicate job's step: copies a page of the source's apps (up to 200,
   * in id order, after the job's cursor) into the copy, each with a new id,
   * and moves the cursor to the page's last source app, in one statement:
   * the page and the cursor commit together, so a rerun goes on after the
   * last page copied and never copies an app twice. Returns the new cursor;
   * undefined once no app is left, once the copy is deleted, or once the
   * claim lapsed (another worker took the job). The copy's row is read under
   * a share lock, as `appDAO.create` does, so a delete of the copy waits
   * for the page, and its job then deletes the page's apps too.
   */
  copyApps: (sourceId: string, projectId: string, job: JobClaim) => {
    const page = db.$with("page").as(
      db
        .select({
          sourceId: sql<string>`${activeApps.id}`.as("source_id"),
          name: activeApps.name,
          platform: activeApps.platform,
        })
        .from(activeApps)
        .where(
          and(
            eq(activeApps.projectId, sourceId),
            sql`exists (select 1 from active_projects p where p.id = ${sourceId}::uuid)`,
            whereNotNull(gt, activeApps.id, job.cursor ?? undefined),
          ),
        )
        .orderBy(activeApps.id)
        .limit(200),
    );
    const target = db.$with("target").as(
      db
        .select({ targetId: sql<string>`${activeProjects.id}`.as("target_id") })
        .from(activeProjects)
        .where(eq(activeProjects.id, projectId))
        .for("share"),
    );
    const moved = db.$with("moved").as(
      db
        .update(jobs)
        .set({
          cursor: sql`(select source_id::text from page order by source_id desc limit 1)`,
        })
        .where(
          and(
            eq(jobs.id, job.id),
            eq(jobs.attempts, job.attempts),
            sql`exists (select 1 from page) and exists (select 1 from target)`,
          ),
        )
        .returning({ cursor: jobs.cursor }),
    );
    const copies = db.$with("copies").as(
      db.insert(apps).select(
        db
          .select({
            projectId: sql<string>`${target.targetId}`.as("project_id"),
            name: page.name,
            platform: page.platform,
          })
          .from(page)
          .crossJoin(target)
          .crossJoin(moved)
          .orderBy(page.sourceId),
      )
      .returning({ id: apps.id, platform: apps.platform }),
    );
    const cards = db.$with("cards").as(
      db.insert(metricCards).select(
        db
          .select({
            appId: copies.id,
            position: sql<number>`defaults.ordinality`.as("position"),
            label: sql<string>`defaults.card->>'label'`.as("label"),
            metric: sql<string>`defaults.card->>'metric'`.as("metric"),
            dimension: sql<string | null>`defaults.card->>'dimension'`.as(
              "dimension",
            ),
            summary: sql<CardSummary>`defaults.card->>'summary'`.as("summary"),
            format: sql<CardFormat>`defaults.card->>'format'`.as("format"),
            suffix: sql<string>`defaults.card->>'suffix'`.as("suffix"),
          })
          .from(copies)
          .crossJoin(
            sql`jsonb_array_elements(${JSON.stringify(defaultMetricCards)}::text::jsonb -> ${copies.platform}) with ordinality as defaults(card, ordinality)`,
          ),
      ),
    );
    return db
      .with(page, target, moved, copies, cards)
      .select({ cursor: moved.cursor })
      .from(moved)
      .then(([row]) => row?.cursor ?? undefined);
  },

  /**
   * A copy's duplication while its job is queued: the apps copied so far
   * and the source's apps the job has yet to reach (after its cursor), both
   * counted when read, so the progress stays right while the source changes
   * (the copy is not a snapshot). Undefined once the job is done, or for a
   * project that is not being copied. The job is found by the
   * `jobs_project_id_index`. The subqueries name the job's columns raw:
   * Drizzle drops table names in a single-table select.
   */
  duplication: (id: string) =>
    db
      .select({
        copied: sql<number>`(select count(*)::int from active_apps a where a.project_id = ${id})`,
        remaining: sql<number>`(select count(*)::int from active_apps a
          where a.project_id = (jobs.payload->>'sourceId')::uuid
            and (jobs.cursor is null or a.id > jobs.cursor::uuid))`,
      })
      .from(jobs)
      .where(
        and(
          sql`${jobs.payload}->>'projectId' = ${id}`,
          eq(jobs.name, "project.duplicate"),
          sql`exists (select 1 from active_projects p where p.id = ${id}::uuid)`,
        ),
      )
      .limit(1)
      .then(([row]) => row),

  /**
   * The project, with its app count, unresolved issues and flag count. The
   * subqueries alias their tables: Drizzle drops table names from columns in
   * a single-table select, which makes correlated references ambiguous.
   */
  findById: (id: string) =>
    db
      .select({
        ...activeProjectPublicFields,
        appCount: sql<number>`(select count(*)::int from active_apps a where a.project_id = active_projects.id)`,
        openIssues: sql<number>`(select count(*)::int from (select 1 from active_apps a join issues i on i.app_id = a.id
          where a.project_id = active_projects.id and i.status = 'unresolved' limit 1000) i)`,
        flags: sql<number>`(select count(*)::int from feature_flags f where f.project_id = active_projects.id)`,
      })
      .from(activeProjects)
      .where(eq(activeProjects.id, id))
      .limit(1)
      .then(([row]) => row),

  update: (
    id: string,
    data: Partial<Pick<ProjectInsert, "name" | "description">>,
  ) =>
    db
      .update(projects)
      .set(data)
      .where(and(eq(projects.id, id), eq(projects.active, true)))
      .returning(projectPublicFields)
      .then(([row]) => row),

  /**
   * The page of projects in the scope, each with its counts (as findById)
   * and whether the caller can write it.
   */
  list: (scope: Scope) =>
    db
      .with(scope)
      .select({
        ...activeProjectPublicFields,
        appCount: sql<number>`(select count(*)::int from active_apps a where a.project_id = active_projects.id)`,
        openIssues: sql<number>`(select count(*)::int from (select 1 from active_apps a join issues i on i.app_id = a.id
          where a.project_id = active_projects.id and i.status = 'unresolved' limit 1000) i)`,
        flags: sql<number>`(select count(*)::int from feature_flags f where f.project_id = active_projects.id)`,
        canWrite: scope.writable,
      })
      .from(scope)
      .innerJoin(activeProjects, eq(activeProjects.id, scope.projectId))
      .orderBy(desc(activeProjects.id))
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
   * project, so a picker shows every link checked, not only the 8 its
   * row names. A source's links sit in one of the two tables; the probe of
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
        id: activeProjects.id,
        name: activeProjects.name,
        ...(page.source && {
          linked: sql<boolean>`(
            exists (select 1 from permission_rules_projects l
                     where l.permission_rule_id = ${page.source} and l.project_id = active_projects.id)
            or exists (select 1 from permission_grants_projects l
                     where l.permission_grant_id = ${page.source} and l.project_id = active_projects.id))`,
        }),
      })
      .from(activeProjects)
      .where(
        sql`(lower(${activeProjects.name}) collate "C", ${activeProjects.id})
            > (greatest(lower(${prefix}) collate "C", lower(${page.cursorName ?? ""}) collate "C"),
               ${page.cursor ?? "00000000-0000-0000-0000-000000000000"}::uuid)
          and lower(${activeProjects.name}) collate "C" < lower(${prefix}) || chr(1114111)`,
      )
      .orderBy(sql`lower(${activeProjects.name}) collate "C"`, activeProjects.id)
      .limit(cursorLimit(page.limit)),

  delete: (id: string, purgeAfterMs?: number) => {
    const gone = db.$with("gone").as(
      db
        .update(projects)
        .set({ active: false })
        .where(and(eq(projects.id, id), eq(projects.active, true)))
        .returning({ id: sql<string>`${projects.id}`.as("id") }),
    );
    const deleteJob = db.$with("delete_job").as(
      db.insert(jobs).select(
        db
          .select({
            name: sql<"project.delete">`'project.delete'`.as("name"),
            payload: sql<{
              projectId: string;
            }>`jsonb_build_object('projectId', ${gone.id})`.as("payload"),
          })
          .from(gone),
      ),
    );
    const ruleLinks = db.$with("rule_links").as(
      db.delete(permissionsRulesProjects).where(inArray(permissionsRulesProjects.projectId, db.select({ id: gone.id }).from(gone))),
    );
    const grantLinks = db.$with("grant_links").as(
      db.delete(permissionsGrantsProjects).where(inArray(permissionsGrantsProjects.projectId, db.select({ id: gone.id }).from(gone))),
    );
    const purgeJob = db.$with("purge_job").as(
      db.insert(jobs).select(
        db
          .select({
            name: sql<"app.purge">`'app.purge'`.as("name"),
            payload: sql<{
              projectId: string;
            }>`jsonb_build_object('projectId', ${gone.id})`.as("payload"),
            runAfter:
              sql<string>`now() + ${purgeAfterMs ?? 0} * interval '1 millisecond'`.as(
                "run_after",
              ),
          })
          .from(gone),
      ),
    );
    return db
      .with(gone, deleteJob, ruleLinks, grantLinks, ...(purgeAfterMs === undefined ? [] : [purgeJob]))
      .select()
      .from(gone)
      .then(([row]) => row);
  },

  deleteInactive: (id: string, job: JobClaim) =>
    db.delete(projects).where(and(
      eq(projects.id, id),
      eq(projects.active, false),
      sql`not exists (select 1 from apps where project_id = ${id}::uuid)`,
      sql`exists (select 1 from jobs where id = ${job.id}::uuid and attempts = ${job.attempts})`,
    )),

  deleteInactiveIfEmpty: (id: string) =>
    db.delete(projects).where(and(
      eq(projects.id, id), eq(projects.active, false),
      sql`not exists (select 1 from apps where project_id = ${id}::uuid)`,
      sql`not exists (select 1 from feature_flags where project_id = ${id}::uuid)`,
      sql`not exists (select 1 from segments where project_id = ${id}::uuid)`,
      sql`not exists (select 1 from alert_channels where project_id = ${id}::uuid)`,
    )),
};
