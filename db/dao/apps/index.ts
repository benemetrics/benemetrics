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
import type { ScrapeConfig } from "shared/apps";
import { eq, and, asc, gt, isNotNull, ne, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

export const appDAO = {
  // A project holds any number of apps. A missing project fails the
  // foreign key (409).
  create: (data: Pick<AppInsert, "projectId" | "name" | "platform">) =>
    db.insert(apps).values(data).returning(appPublicFields).then(one),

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

  delete: (id: string, beforeCommit: (gone: AppKeys[]) => unknown) =>
    db.transaction(async (tx) => {
      const gone = await tx
        .delete(apps)
        .where(eq(apps.id, id))
        .returning(appKeyFields);
      await beforeCommit(gone);
      return gone;
    }),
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

  claimDueScrapes: () =>
    db
      .update(appServices)
      .set({ scrapedAt: sql`now()` })
      .from(apps)
      .where(
        and(
          eq(apps.id, appServices.appId),
          isNotNull(appServices.scrapeConfig),
          sql`(${appServices.scrapedAt} is null or ${appServices.scrapedAt} <= now() - make_interval(secs => (${appServices.scrapeConfig}->>'frequency')::int - 5))`,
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
      .where(eq(appSdks.tokenHash, tokenHash))
      .then(([row]) => row),

  rotateToken: async (appId: string) => {
    const token = `smt_${crypto.randomUUID().replaceAll("-", "")}`;
    const tokenHash = Bun.SHA256.hash(token, "hex");
    const tokenPrefix = token.slice(0, 8);
    const [row] = await db
      .insert(appSdks)
      .select(
        db
          .select({
            appId: apps.id,
            platform: apps.platform,
            tokenHash: sql`${tokenHash}`.as("token_hash"),
            tokenPrefix: sql`${tokenPrefix}`.as("token_prefix"),
          })
          .from(apps)
          .where(and(eq(apps.id, appId), ne(apps.platform, "service"))),
      )
      .onConflictDoUpdate({
        target: appSdks.appId,
        set: { tokenHash, tokenPrefix, lastUsedAt: null },
      })
      .returning({
        ...tokenFields,
        oldTokenHash: sql<string | null>`old.token_hash`,
      });
    return row && { ...row, token };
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
