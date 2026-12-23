import type { SQL } from "bun";
import {
  and, eq, exists, inArray,
  notExists, sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { pgSchema, text, union } from "drizzle-orm/pg-core";
import { objectStore } from "../backend/object-store";
import { apps, appSdks } from "./schema/apps";
import { issues } from "./schema/issues";
import { jobs } from "./schema/jobs";
import { projects } from "./schema/project";
import { sourceMaps } from "./schema/source-maps";

const information = pgSchema("information_schema");
const tables = information.table("tables", {
  schema: text("table_schema"),
  name: text("table_name"),
});
const constraints = information.table("table_constraints", {
  schema: text("table_schema"),
  name: text("constraint_name"),
});

/** Finish database cleanup left by the old delete jobs before adding FKs. */
export async function cleanupLegacyOrphans(client: SQL, store = objectStore()): Promise<void> {
  const db = drizzle({ client });
  const present = new Set(
    (
      await db
        .select({ name: tables.name })
        .from(tables)
        .where(
          and(
            eq(tables.schema, "public"),
            inArray(tables.name, ["apps", "projects", "issues", "source_maps", "app_sdks", "jobs"]),
          ),
        )
    ).map((row) => row.name),
  );
  if (!["apps", "projects", "issues", "source_maps", "app_sdks"].every((name) => present.has(name))) return;
  const foreignKeys = new Set(
    (
      await db
        .select({ name: constraints.name })
        .from(constraints)
        .where(
          and(
            eq(constraints.schema, "public"),
            inArray(constraints.name, [
              "apps_project_id_projects_id_fkey",
              "issues_app_id_apps_id_fkey",
              "source_maps_app_id_app_sdks_app_id_fkey",
            ]),
          ),
        )
    ).map((row) => row.name),
  );
  const hasApps = foreignKeys.has("apps_project_id_projects_id_fkey");
  const hasIssues = foreignKeys.has("issues_app_id_apps_id_fkey");
  const hasMaps = foreignKeys.has("source_maps_app_id_app_sdks_app_id_fkey");
  if (hasApps && hasIssues && hasMaps) return;

  const appWithoutProject = notExists(db.select({ id: projects.id }).from(projects).where(eq(projects.id, apps.projectId)));
  const issueWithoutApp = notExists(db.select({ id: apps.id }).from(apps).where(eq(apps.id, issues.appId)));
  const mapWithoutSdk = notExists(db.select({ appId: appSdks.appId }).from(appSdks).where(eq(appSdks.appId, sourceMaps.appId)));
  if (!present.has("jobs")) {
    const [orphan] = await union(
      db.select({ id: apps.id }).from(apps).where(appWithoutProject).limit(1),
      db.select({ id: issues.id }).from(issues).where(issueWithoutApp).limit(1),
      db.select({ id: sourceMaps.id }).from(sourceMaps).where(mapWithoutSdk).limit(1),
    ).limit(1);
    if (orphan) throw new Error("Legacy cleanup requires the jobs table; upgrade to the previous version first");
    return;
  }

  if (!hasApps) {
    for (;;) {
      const rows = await db.select({ id: apps.id }).from(apps).where(appWithoutProject).limit(100);
      if (rows.length === 0) break;
      const ids = rows.map((row) => row.id);
      await db.insert(jobs).select(
        db
          .select({
            name: sql<"app.delete">`'app.delete'`.as("name"),
            payload: sql<{ appId: string }>`jsonb_build_object('appId', ${apps.id})`.as("payload"),
          })
          .from(apps)
          .where(
            and(
              inArray(apps.id, ids),
              appWithoutProject,
              notExists(
                db
                  .select({ id: jobs.id })
                  .from(jobs)
                  .where(and(eq(jobs.name, "app.delete"), eq(sql`${jobs.payload}->>'appId'`, sql`${apps.id}::text`))),
              ),
            ),
          ),
      );
      for (;;) {
        const removed = await db
          .delete(issues)
          .where(
            inArray(
              issues.id,
              db
                .select({ id: issues.id })
                .from(issues)
                .where(
                  and(
                    inArray(issues.appId, ids),
                    exists(db.select({ id: apps.id }).from(apps).where(and(eq(apps.id, issues.appId), appWithoutProject))),
                  ),
                )
                .limit(1000),
            ),
          )
          .returning({ id: issues.id });
        if (removed.length === 0) break;
      }
      for (;;) {
        const removed = await db
          .delete(sourceMaps)
          .where(
            inArray(
              sourceMaps.id,
              db
                .select({ id: sourceMaps.id })
                .from(sourceMaps)
                .where(
                  and(
                    inArray(sourceMaps.appId, ids),
                    exists(db.select({ id: apps.id }).from(apps).where(and(eq(apps.id, sourceMaps.appId), appWithoutProject))),
                  ),
                )
                .limit(1000),
            ),
          )
          .returning({ id: sourceMaps.id });
        if (removed.length === 0) break;
      }
      await db.delete(apps).where(and(inArray(apps.id, ids), appWithoutProject));
    }
  }

  // Keep the old app-delete jobs: they still remove source-map bodies. If an
  // orphan lacks a job, enqueue one before removing any of its rows.
  for (;;) {
    const orphan = union(
      db
        .select({ appId: issues.appId })
        .from(issues)
        .where(
          and(
            issueWithoutApp,
            notExists(
              db
                .select({ id: jobs.id })
                .from(jobs)
                .where(and(eq(jobs.name, "app.delete"), eq(sql`${jobs.payload}->>'appId'`, sql`${issues.appId}::text`))),
            ),
          ),
        )
        .limit(100),
      db
        .select({ appId: sourceMaps.appId })
        .from(sourceMaps)
        .where(
          and(
            notExists(db.select({ id: apps.id }).from(apps).where(eq(apps.id, sourceMaps.appId))),
            notExists(
              db
                .select({ id: jobs.id })
                .from(jobs)
                .where(and(eq(jobs.name, "app.delete"), eq(sql`${jobs.payload}->>'appId'`, sql`${sourceMaps.appId}::text`))),
            ),
          ),
        )
        .limit(100),
    ).as("orphan");
    const queued = await db
      .insert(jobs)
      .select(
        db
          .select({
            name: sql<"app.delete">`'app.delete'`.as("name"),
            payload: sql<{ appId: string }>`jsonb_build_object('appId', ${orphan.appId})`.as("payload"),
          })
          .from(orphan)
          .limit(100),
      )
      .returning({ id: jobs.id });
    if (queued.length === 0) break;
  }
  if (!hasIssues) {
    for (;;) {
      const removed = await db
        .delete(issues)
        .where(inArray(issues.id, db.select({ id: issues.id }).from(issues).where(issueWithoutApp).limit(1000)))
        .returning({ id: issues.id });
      if (removed.length === 0) break;
    }
  }
  if (!hasMaps) {
    for (;;) {
      const rows = await db
        .select({
          id: sourceMaps.id,
          appId: sourceMaps.appId,
          checksum: sourceMaps.checksum,
          appExists: sql<boolean>`${exists(db.select({ id: apps.id }).from(apps).where(eq(apps.id, sourceMaps.appId)))}`,
        })
        .from(sourceMaps)
        .where(mapWithoutSdk)
        .limit(200);
      if (rows.length === 0) break;
      for (const row of rows) {
        if (row.appExists) await store.delete(`sourcemaps/${row.appId}/${row.checksum}`);
      }
      await db.delete(sourceMaps).where(inArray(sourceMaps.id, rows.map((row) => row.id)));
    }
  }
}
