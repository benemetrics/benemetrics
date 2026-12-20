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
import { and, eq, count, desc, exists, gt, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { alertChannels } from "db/schema/alerts";
import { featureFlags, segments } from "db/schema/feature-flags";
import { issues } from "db/schema/issues";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { requiredRow, whereNotNull } from "db/utils";
import type { Scope } from "../permissions/scope";
import type { JobClaim } from "backend/jobs";
import { jobs } from "db/schema/jobs";
import { metricCards } from "db/schema/metric-cards";

const openIssues = new QueryBuilder()
  .select({ one: sql`1`.as("one") })
  .from(activeApps)
  .innerJoin(issues, eq(issues.appId, activeApps.id))
  .where(and(eq(activeApps.projectId, activeProjects.id), eq(issues.status, "unresolved")))
  .limit(1000)
  .as("i");

const projectCounts = {
  appCount: sql<number>`${new QueryBuilder()
    .select({ count: count() })
    .from(activeApps)
    .where(eq(activeApps.projectId, activeProjects.id))}`.mapWith(Number),
  openIssues: sql<number>`${new QueryBuilder().select({ count: count() }).from(openIssues)}`.mapWith(Number),
  flags: sql<number>`${new QueryBuilder()
    .select({ count: count() })
    .from(featureFlags)
    .where(eq(featureFlags.projectId, activeProjects.id))}`.mapWith(Number),
};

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
            exists(db.select({ id: activeProjects.id }).from(activeProjects).where(eq(activeProjects.id, sourceId))),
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
          cursor: sql`${db
            .select({ cursor: sql`${page.sourceId}::text` })
            .from(page)
            .orderBy(desc(page.sourceId))
            .limit(1)}`,
        })
        .where(
          and(
            eq(jobs.id, job.id),
            eq(jobs.attempts, job.attempts),
            exists(db.select({ id: page.sourceId }).from(page)),
            exists(db.select({ id: target.targetId }).from(target)),
          ),
        )
        .returning({ cursor: jobs.cursor }),
    );
    const fresh = db.$with("fresh").as(
      db
        .select({
          sourceId: sql<string>`${page.sourceId}`.as("fresh_source_id"),
          id: sql<string>`uuidv7()`.as("id"),
          projectId: sql<string>`${target.targetId}`.as("project_id"),
          name: page.name,
          platform: page.platform,
        })
        .from(page)
        .crossJoin(target)
        .crossJoin(moved)
        .orderBy(page.sourceId),
    );
    const copies = db.$with("copies").as(
      db
        .insert(apps)
        .select(
          db
            .select({
              id: fresh.id,
              projectId: fresh.projectId,
              name: fresh.name,
              platform: fresh.platform,
            })
            .from(fresh),
        )
        .returning({ id: apps.id }),
    );
    const cards = db.$with("cards").as(
      db.insert(metricCards).select(
        db
          .select({
            appId: fresh.id,
            position: metricCards.position,
            label: metricCards.label,
            metric: metricCards.metric,
            dimension: metricCards.dimension,
            summary: metricCards.summary,
            format: metricCards.format,
            suffix: metricCards.suffix,
          })
          .from(fresh)
          .innerJoin(metricCards, eq(metricCards.appId, fresh.sourceId)),
      ),
    );
    return db
      .with(page, target, moved, fresh, copies, cards)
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
   * `jobs_project_id_index`.
   */
  duplication: (id: string) =>
    db
      .select({
        copied: sql<number>`${db
          .select({ count: count() })
          .from(activeApps)
          .where(eq(activeApps.projectId, id))}`.mapWith(Number),
        remaining: sql<number>`${db
          .select({ count: count() })
          .from(activeApps)
          .where(
            and(
              eq(activeApps.projectId, sql`(${jobs.payload}->>'sourceId')::uuid`),
              or(isNull(jobs.cursor), gt(activeApps.id, sql`${jobs.cursor}::uuid`)),
            ),
          )}`.mapWith(Number),
      })
      .from(jobs)
      .where(
        and(
          sql`${jobs.payload}->>'projectId' = ${id}`,
          eq(jobs.name, "project.duplicate"),
          exists(db.select({ id: activeProjects.id }).from(activeProjects).where(eq(activeProjects.id, id))),
        ),
      )
      .limit(1)
      .then(([row]) => row),

  /**
   * The project, with its app count, unresolved issues and flag count.
   */
  findById: (id: string) =>
    db
      .select({
        ...activeProjectPublicFields,
        ...projectCounts,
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
        ...projectCounts,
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
   * the other finds nothing.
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
          linked: sql<boolean>`${or(
            exists(
              db
                .select({ id: permissionsRulesProjects.id })
                .from(permissionsRulesProjects)
                .where(
                  and(
                    eq(permissionsRulesProjects.permissionRuleId, page.source),
                    eq(permissionsRulesProjects.projectId, activeProjects.id),
                  ),
                ),
            ),
            exists(
              db
                .select({ id: permissionsGrantsProjects.id })
                .from(permissionsGrantsProjects)
                .where(
                  and(
                    eq(permissionsGrantsProjects.permissionGrantId, page.source),
                    eq(permissionsGrantsProjects.projectId, activeProjects.id),
                  ),
                ),
            ),
          )}`,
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
      notExists(db.select({ id: apps.id }).from(apps).where(eq(apps.projectId, id))),
      exists(db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.id, job.id), eq(jobs.attempts, job.attempts)))),
    )),

  deleteInactiveIfEmpty: (id: string) =>
    db.delete(projects).where(and(
      eq(projects.id, id), eq(projects.active, false),
      notExists(db.select({ id: apps.id }).from(apps).where(eq(apps.projectId, id))),
      notExists(db.select({ id: featureFlags.id }).from(featureFlags).where(eq(featureFlags.projectId, id))),
      notExists(db.select({ id: segments.id }).from(segments).where(eq(segments.projectId, id))),
      notExists(db.select({ id: alertChannels.id }).from(alertChannels).where(eq(alertChannels.projectId, id))),
    )),
};
