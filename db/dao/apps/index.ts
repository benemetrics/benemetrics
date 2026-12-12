import { db } from "db";
import {
  apps,
  activeApps,
  appKeyFields,
  hexKey,
  appPublicFields,
  appSdks,
  appServices,
  appServiceFields,
  type AppInsert,
  type AppKeys,
} from "db/schema/apps";
import { activeProjects } from "db/schema/project";
import { issues } from "db/schema/issues";
import type { ScrapeConfig } from "shared/apps";
import { eq, and, asc, gt, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { requiredRow, whereNotNull } from "db/utils";
import type { JobClaim } from "backend/jobs";
import { jobs } from "db/schema/jobs";

const activeAppPublicFields = {
  id: activeApps.id,
  name: activeApps.name,
  projectId: activeApps.projectId,
  platform: activeApps.platform,
  publicKey: hexKey(activeApps.publicKey),
  updatedAt: activeApps.updatedAt,
};

export const appDAO = {
  // A project holds any number of apps. The insert reads the project row
  // under a share lock, so a project delete waits for it to commit (and
  // its job then deletes the app too), and a project already deleted adds
  // nothing (undefined).
  create: (data: Pick<AppInsert, "projectId" | "name" | "platform">) =>
    db
      .insert(apps)
      .select(
        db
          .select({
            projectId: activeProjects.id,
            name: sql<string>`${data.name}`.as("name"),
            platform: sql<string>`${data.platform}`.as("platform"),
          })
          .from(activeProjects)
          .where(eq(activeProjects.id, data.projectId))
          .for("share"),
      )
      .returning(appPublicFields)
      .then(([row]) => row),

  findById: (id: string) =>
    db
      .select({ ...activeAppPublicFields, ...appServiceFields })
      .from(activeApps)
      .leftJoin(appServices, eq(appServices.appId, activeApps.id))
      .where(eq(activeApps.id, id))
      .then(([row]) => row),

  // The ingest app: its log setup rides along, so one cached value serves
  // the envelope routes and the log route.
  findByPublicKey: (publicKey: string) =>
    db
      .select({
        id: activeApps.id,
        projectId: activeApps.projectId,
        platform: activeApps.platform,
        publicKey: hexKey(activeApps.publicKey),
        logConfig: appServices.logConfig,
      })
      .from(activeApps)
      // A deleted project's apps take no more events.
      .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
      .leftJoin(appServices, eq(appServices.appId, activeApps.id))
      .where(eq(activeApps.publicKey, publicKey))
      .then(([row]) => row),

  update: (id: string, data: Pick<AppInsert, "name">) =>
    db
      .update(apps)
      .set(data)
      .where(and(eq(apps.id, id), eq(apps.active, true)))
      .returning(appPublicFields)
      .then(([row]) => row),

  /** A page of the project's apps, oldest first, with their unresolved issues. */
  listByProject: (
    projectId: string,
    options?: { cursor?: string; limit?: number },
  ) =>
    db
      .select({
        ...activeAppPublicFields,
        // Counted up to 1000 (shown as "1,000+").
        openIssues: sql<number>`(select count(*)::int from (select 1 from issues i
          where i.app_id = active_apps.id and i.status = 'unresolved' limit 1000) i)`,
      })
      .from(activeApps)
      .where(
        and(
          eq(activeApps.projectId, projectId),
          whereNotNull(gt, activeApps.id, options?.cursor),
        ),
      )
      .orderBy(asc(activeApps.id))
      .limit(cursorLimit(options?.limit)),

  rotatePublicKey: (id: string) =>
    db
      .update(apps)
      .set({ publicKey: sql`gen_random_uuid()` })
      .where(and(eq(apps.id, id), eq(apps.active, true)))
      .returning({
        ...appPublicFields,
        oldPublicKey: hexKey(sql`old.public_key`),
      })
      .then(([row]) => row),

  // Deactivate the app within its project and return its keys for `forgetApps`.
  // The same statement
  // queues, from the deleted row, the app delete job (its issues and source
  // maps, see deleteIssues) and, given `purgeAfterMs`, its purge, due then:
  // the jobs commit with the delete, and a delete that finds no row (a
  // repeat, another project's app, an unknown id) queues nothing.
  delete: (
    id: string,
    projectId: string,
    purgeAfterMs?: number,
  ): Promise<AppKeys[]> => {
    const gone = db.$with("gone").as(
      db
        .update(apps)
        .set({ active: false })
        .where(and(eq(apps.id, id), eq(apps.projectId, projectId), eq(apps.active, true)))
        .returning({
          id: sql<string>`${apps.id}`.as("id"),
          publicKey: sql<string>`${appKeyFields.publicKey}`.as("public_key"),
          tokenHash: sql<string | null>`${appKeyFields.tokenHash}`.as(
            "token_hash",
          ),
        }),
    );
    const deleteJob = db.$with("delete_job").as(
      db.insert(jobs).select(
        db
          .select({
            name: sql<"app.delete">`'app.delete'`.as("name"),
            payload: sql<{
              appId: string;
            }>`jsonb_build_object('appId', ${gone.id}, 'projectId', ${projectId}::uuid)`.as("payload"),
          })
          .from(gone),
      ),
    );
    const purgeJob = db.$with("purge_job").as(
      db.insert(jobs).select(
        db
          .select({
            name: sql<"app.purge">`'app.purge'`.as("name"),
            payload: sql<{
              projectId: string;
              appId: string;
            }>`jsonb_build_object('projectId', ${projectId}::uuid, 'appId', ${gone.id})`.as(
              "payload",
            ),
            runAfter:
              sql<string>`now() + ${purgeAfterMs ?? 0} * interval '1 millisecond'`.as(
                "run_after",
              ),
          })
          .from(gone),
      ),
    );
    return db
      .with(gone, deleteJob, ...(purgeAfterMs === undefined ? [] : [purgeJob]))
      .select()
      .from(gone);
  },

  /**
   * The project delete job's step: deactivates the deleted project's next app
   * (in id order, after the job's cursor), queues its app delete job, and
   * moves the cursor to it, in one statement, so a rerun goes on after the
   * last app deleted. Returns the cursor (the app's id) and the app's keys
   * for `forget`: a null cursor once no app is left, no keys when a
   * concurrent delete took the app first (its job finds it gone), and
   * undefined once the claim lapsed (another worker took the job).
   */
  deleteNext: (projectId: string, job: JobClaim) => {
    const next = db.$with("next").as(
      db
        .select({ appId: sql<string>`${apps.id}`.as("app_id") })
        .from(apps)
        .where(
          and(
            eq(apps.projectId, projectId), eq(apps.active, true),
            whereNotNull(gt, apps.id, job.cursor ?? undefined),
          ),
        )
        .orderBy(apps.id)
        .limit(1),
    );
    const moved = db.$with("moved").as(
      db
        .update(jobs)
        .set({ cursor: sql`(select app_id::text from next)` })
        .where(and(eq(jobs.id, job.id), eq(jobs.attempts, job.attempts)))
        .returning({ cursor: jobs.cursor }),
    );
    const gone = db.$with("gone").as(
      db
        .update(apps)
        .set({ active: false })
        .where(
          and(
            sql`${apps.id} = (select app_id from next)`,
            eq(apps.projectId, projectId), eq(apps.active, true),
            sql`exists (select 1 from moved)`,
          ),
        )
        .returning({
          id: sql<string>`${apps.id}`.as("id"),
          publicKey: sql<string>`${appKeyFields.publicKey}`.as("public_key"),
          tokenHash: sql<string | null>`${appKeyFields.tokenHash}`.as(
            "token_hash",
          ),
        }),
    );
    const queued = db.$with("queued").as(
      db.insert(jobs).select(
        db
          .select({
            name: sql<"app.delete">`'app.delete'`.as("name"),
            payload: sql<{
              appId: string;
            }>`jsonb_build_object('appId', ${gone.id}, 'projectId', ${projectId}::uuid)`.as("payload"),
          })
          .from(gone),
      ),
    );
    return db
      .with(next, moved, gone, queued)
      .select({
        cursor: moved.cursor,
        // Null without an app deleted: Drizzle types a left-joined CTE's
        // fields as they are inside it.
        publicKey: sql<string | null>`${gone.publicKey}`,
        tokenHash: sql<string | null>`${gone.tokenHash}`,
      })
      .from(moved)
      .leftJoin(gone, sql`true`)
      .then(([row]) => row);
  },

  // The app delete job: a page of a deleted app's issues (up to 1000).
  deleteIssues: (appId: string) =>
    db
      .delete(issues)
      .where(
        inArray(
          issues.id,
          db
            .select({ id: issues.id })
            .from(issues)
            .where(eq(issues.appId, appId))
            .limit(1000),
        ),
      )
      .returning({ id: issues.id }),

  deleteInactive: (appId: string) =>
    db.delete(apps).where(and(eq(apps.id, appId), eq(apps.active, false)))
      .returning({ id: apps.id }),
};

export const appServiceDAO = {
  clearScrapeConfig: (appId: string) =>
    db
      .update(appServices)
      .set({ scrapeConfig: null })
      .where(and(eq(appServices.appId, appId), sql`exists (select 1 from active_apps where id = ${appId}::uuid)`)),

  set: (
    appId: string,
    data: Omit<typeof appServices.$inferInsert, "appId" | "platform">,
  ) => {
    const app = db.$with("app").as(
      db.select({ id: apps.id, publicKey: sql<string>`${hexKey(apps.publicKey)}`.as("public_key") })
        .from(apps).where(and(eq(apps.id, appId), eq(apps.active, true))).for("update"),
    );
    return db.with(app)
      .insert(appServices)
      .values({ appId: sql`(select id from app)`, ...data })
      .onConflictDoUpdate({ target: appServices.appId, set: data })
      .returning({ ...appServiceFields, publicKey: sql<string>`(select public_key from app)` })
      .then(([row]) => requiredRow(row));
  },

  // Claims up to 200 due scrapes (marks them scraped now); the scraper
  // claims again until a claim comes back short. A deleted project's apps
  // are never due. `skip locked`: replicas claiming at once split the due
  // scrapes instead of waiting on each other.
  claimDueScrapes: () =>
    db
      .update(appServices)
      .set({ scrapedAt: sql`now()` })
      .from(apps)
      .where(
        and(
          eq(apps.id, appServices.appId), eq(apps.active, true),
          inArray(
            appServices.appId,
            db
              .select({ appId: appServices.appId })
              .from(appServices)
              .innerJoin(activeApps, eq(activeApps.id, appServices.appId))
              .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
              .where(
                and(
                  isNotNull(appServices.scrapeConfig),
                  sql`(${appServices.scrapedAt} is null or ${appServices.scrapedAt} <= now() - make_interval(secs => (${appServices.scrapeConfig}->>'frequency')::int - 5))`,
                ),
              )
              .limit(MAX_LIMIT)
              .for("update", { of: appServices, skipLocked: true }),
          ),
        ),
      )
      .returning({
        id: apps.id,
        projectId: apps.projectId,
        config: sql<ScrapeConfig>`${appServices.scrapeConfig}`,
      }),
};

const tokenFields = {
  tokenPrefix: appSdks.tokenPrefix,
  lastUsedAt: appSdks.lastUsedAt,
};

export const appSdkDAO = {
  findToken: (appId: string) =>
    db
      .select(tokenFields)
      .from(appSdks)
      .innerJoin(activeApps, eq(activeApps.id, appSdks.appId))
      .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
      .where(eq(appSdks.appId, appId))
      .then(([row]) => row),

  findByTokenHash: (tokenHash: string) =>
    db
      .select({ appId: appSdks.appId })
      .from(appSdks)
      // A deleted project's apps take no more uploads.
      .innerJoin(activeApps, eq(activeApps.id, appSdks.appId))
      .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
      .where(eq(appSdks.tokenHash, tokenHash))
      .then(([row]) => row),

  // A new token for the app, in one statement with the app's lookup:
  // undefined for no app (404), null for a service app (no source maps).
  rotateToken: async (appId: string) => {
    const token = `smt_${crypto.randomUUID().replaceAll("-", "")}`;
    const tokenHash = Bun.SHA256.hash(token, "hex");
    const tokenPrefix = token.slice(0, 8);
    const app = db
      .$with("app")
      .as(
        db
          .select({ appId: activeApps.id, platform: activeApps.platform })
          .from(activeApps)
          .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
          .where(eq(activeApps.id, appId)).for("share"),
      );
    const rotated = db.$with("rotated").as(
      db
        .insert(appSdks)
        .select(
          db
            .select({
              appId: app.appId,
              platform: app.platform,
              tokenHash: sql`${tokenHash}`.as("token_hash"),
              tokenPrefix: sql`${tokenPrefix}`.as("token_prefix"),
            })
            .from(app)
            .where(ne(app.platform, "service")),
        )
        .onConflictDoUpdate({
          target: appSdks.appId,
          set: { tokenHash, tokenPrefix, lastUsedAt: null },
        })
        .returning({
          appId: appSdks.appId,
          lastUsedAt: appSdks.lastUsedAt,
          oldTokenHash: sql<string | null>`old.token_hash`.as("old_token_hash"),
        }),
    );
    const [row] = await db
      .with(app, rotated)
      .select({
        rotated: rotated.appId,
        lastUsedAt: rotated.lastUsedAt,
        oldTokenHash: rotated.oldTokenHash,
      })
      .from(app)
      .leftJoin(rotated, eq(rotated.appId, app.appId));
    if (!row) return undefined;
    if (row.rotated === null) return null;
    return {
      token,
      tokenPrefix,
      lastUsedAt: row.lastUsedAt,
      oldTokenHash: row.oldTokenHash,
    };
  },

  touchLastUsed: (appId: string) =>
    db
      .update(appSdks)
      .set({ lastUsedAt: sql`now()` })
      .where(
        and(
          eq(appSdks.appId, appId),
          sql`exists (select 1 from active_apps where id = ${appId}::uuid)`,
          sql`coalesce(${appSdks.lastUsedAt}, '-infinity') < now() - interval '1 minute'`,
        ),
      ),
};
