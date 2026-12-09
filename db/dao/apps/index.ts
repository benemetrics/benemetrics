import { db } from "db";
import {
  apps,
  appKeyFields,
  hexKey,
  appPublicFields,
  appSdks,
  appServices,
  appServiceFields,
  type AppInsert,
  type AppKeys,
} from "db/schema/apps";
import { projects } from "db/schema/project";
import { issues } from "db/schema/issues";
import type { ScrapeConfig } from "shared/apps";
import { eq, and, asc, gt, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { one, whereNotNull } from "db/utils";

export const appDAO = {
  // A project holds any number of apps. The insert reads the project row
  // under a key-share lock, so a project delete waits for it to commit (and
  // its job then deletes the app too), and a project already deleted adds
  // nothing (undefined).
  create: (data: Pick<AppInsert, "projectId" | "name" | "platform">) =>
    db
      .insert(apps)
      .select(
        db
          .select({
            projectId: projects.id,
            name: sql<string>`${data.name}`.as("name"),
            platform: sql<string>`${data.platform}`.as("platform"),
          })
          .from(projects)
          .where(eq(projects.id, data.projectId))
          .for("key share"),
      )
      .returning(appPublicFields)
      .then(([row]) => row),

  findById: (id: string) =>
    db
      .select({ ...appPublicFields, ...appServiceFields })
      .from(apps)
      .leftJoin(appServices, eq(appServices.appId, apps.id))
      .where(eq(apps.id, id))
      .then(([row]) => row),

  // The ingest app: its log setup rides along, so one cached value serves
  // the envelope routes and the log route.
  findByPublicKey: (publicKey: string) =>
    db
      .select({
        id: apps.id,
        projectId: apps.projectId,
        platform: apps.platform,
        publicKey: appPublicFields.publicKey,
        logConfig: appServices.logConfig,
      })
      .from(apps)
      // A deleted project's apps take no more events.
      .innerJoin(projects, eq(projects.id, apps.projectId))
      .leftJoin(appServices, eq(appServices.appId, apps.id))
      .where(eq(apps.publicKey, publicKey))
      .then(([row]) => row),

  update: (id: string, data: Pick<AppInsert, "name">) =>
    db
      .update(apps)
      .set(data)
      .where(eq(apps.id, id))
      .returning(appPublicFields)
      .then(([row]) => row),

  /** A page of the project's apps, oldest first, with their unresolved issues. */
  overviews: (
    projectId: string,
    options?: { cursor?: string; limit?: number },
  ) =>
    db
      .select({
        id: apps.id,
        name: apps.name,
        platform: apps.platform,
        // Counted up to 1000 (shown as "1,000+").
        openIssues: sql<number>`(select count(*)::int from (select 1 from issues i
          where i.app_id = apps.id and i.status = 'unresolved' limit 1000) i)`,
      })
      .from(apps)
      .where(
        and(
          eq(apps.projectId, projectId),
          whereNotNull(gt, apps.id, options?.cursor),
        ),
      )
      .orderBy(asc(apps.id))
      .limit(cursorLimit(options?.limit)),

  listByProject: (
    projectId: string,
    options?: { cursor?: string; limit?: number },
  ) =>
    db
      .select(appPublicFields)
      .from(apps)
      .where(
        and(
          eq(apps.projectId, projectId),
          whereNotNull(gt, apps.id, options?.cursor),
        ),
      )
      .orderBy(asc(apps.id))
      .limit(cursorLimit(options?.limit)),

  rotatePublicKey: (id: string) =>
    db
      .update(apps)
      .set({ publicKey: sql`gen_random_uuid()` })
      .where(eq(apps.id, id))
      .returning({
        ...appPublicFields,
        oldPublicKey: hexKey(sql`old.public_key`),
      })
      .then(([row]) => row),

  // The app's row, if in the project, with its SDK token, setups and alert
  // rules (cascade), returning its keys for `forgetApps`; its issues and
  // source maps are left to the app delete job (deleteIssues).
  delete: (id: string, projectId: string): Promise<AppKeys[]> =>
    db
      .delete(apps)
      .where(and(eq(apps.id, id), eq(apps.projectId, projectId)))
      .returning(appKeyFields),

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
};

export const appServiceDAO = {
  clearScrapeConfig: (appId: string) =>
    db
      .update(appServices)
      .set({ scrapeConfig: null })
      .where(eq(appServices.appId, appId)),

  set: (
    appId: string,
    data: Omit<typeof appServices.$inferInsert, "appId" | "platform">,
  ) =>
    db
      .insert(appServices)
      .values({ appId, ...data })
      .onConflictDoUpdate({ target: appServices.appId, set: data })
      .returning({
        ...appServiceFields,
        publicKey: sql<string>`(select ${hexKey(apps.publicKey)} from ${apps} where ${apps.id} = ${appServices.appId})`,
      })
      .then(one),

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
          eq(apps.id, appServices.appId),
          inArray(
            appServices.appId,
            db
              .select({ appId: appServices.appId })
              .from(appServices)
              .innerJoin(apps, eq(apps.id, appServices.appId))
              .innerJoin(projects, eq(projects.id, apps.projectId))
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
      .where(eq(appSdks.appId, appId))
      .then(([row]) => row),

  findByTokenHash: (tokenHash: string) =>
    db
      .select({ appId: appSdks.appId })
      .from(appSdks)
      // A deleted project's apps take no more uploads.
      .innerJoin(apps, eq(apps.id, appSdks.appId))
      .innerJoin(projects, eq(projects.id, apps.projectId))
      .where(eq(appSdks.tokenHash, tokenHash))
      .then(([row]) => row),

  // A new token for the app, in one statement with the app's lookup:
  // undefined for no app (404), null for a service app (no source maps).
  rotateToken: async (appId: string) => {
    const token = `smt_${crypto.randomUUID().replaceAll("-", "")}`;
    const tokenHash = Bun.SHA256.hash(token, "hex");
    const tokenPrefix = token.slice(0, 8);
    const app = db.$with("app").as(
      db
        .select({ appId: apps.id, platform: apps.platform })
        .from(apps)
        .where(eq(apps.id, appId)),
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
          sql`coalesce(${appSdks.lastUsedAt}, '-infinity') < now() - interval '1 minute'`,
        ),
      ),
};
