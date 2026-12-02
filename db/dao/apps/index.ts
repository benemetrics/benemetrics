import { db } from "db";
import {
  apps,
  appPublicFields,
  appServices,
  appServiceFields,
  hexKey,
  type AppInsert,
} from "db/schema/apps";
import type { ScrapeConfig } from "shared/apps";
import { eq, and, asc, gt, isNotNull, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

export const appDAO = {
  create: (data: AppInsert) =>
    db.insert(apps).values(data).returning(appPublicFields).then(one),

  findById: (id: string) =>
    db
      .select(appPublicFields)
      .from(apps)
      .where(eq(apps.id, id))
      .then(([row]) => row),

  findByPublicKey: (publicKey: string) =>
    db
      .select({
        id: apps.id,
        projectId: apps.projectId,
        platform: apps.platform,
        logConfig: appServices.logConfig,
      })
      .from(apps)
      .leftJoin(appServices, eq(appServices.appId, apps.id))
      .where(eq(apps.publicKey, publicKey))
      .then(([row]) => row),

  update: (id: string, data: Partial<Pick<AppInsert, "name">>) =>
    db
      .update(apps)
      .set(data)
      .where(eq(apps.id, id))
      .returning(appPublicFields)
      .then(([row]) => row),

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
        previousPublicKey: hexKey(sql`old.public_key`),
      })
      .then(([row]) => row),

  delete: (id: string) =>
    db
      .delete(apps)
      .where(eq(apps.id, id))
      .returning(appPublicFields)
      .then(([row]) => row),
};

export const appServiceDAO = {
  find: (appId: string) =>
    db
      .select(appServiceFields)
      .from(appServices)
      .where(eq(appServices.appId, appId))
      .then(([row]) => row),

  set: (
    appId: string,
    data: Omit<typeof appServices.$inferInsert, "appId" | "platform">,
  ) =>
    db
      .insert(appServices)
      .values({ appId, ...data })
      .onConflictDoUpdate({ target: appServices.appId, set: data })
      .returning(appServiceFields)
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
