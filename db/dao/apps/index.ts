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
import type { ScrapeConfig } from "shared/apps";
import { eq, and, asc, gt, isNotNull, lt, ne, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

export const appDAO = {
  // Takes one of the project's 200 app slots in the same statement: no row
  // back means the project is full or gone. The update's row lock orders
  // concurrent creates, so the count never passes 200.
  create: (data: Pick<AppInsert, "projectId" | "name" | "platform">) => {
    const slot = db.$with("slot").as(
      db
        .update(projects)
        .set({ appCount: sql`${projects.appCount} + 1` })
        .where(and(eq(projects.id, data.projectId), lt(projects.appCount, 200)))
        .returning({ projectId: projects.id }),
    );
    return db
      .with(slot)
      .insert(apps)
      .select(
        db
          .select({
            projectId: slot.projectId,
            name: sql<string>`${data.name}`.as("name"),
            platform: sql<string>`${data.platform}`.as("platform"),
          })
          .from(slot),
      )
      .returning(appPublicFields)
      .then(([row]) => row);
  },

  findProjectId: (id: string) =>
    db
      .select({ projectId: apps.projectId })
      .from(apps)
      .where(eq(apps.id, id))
      .then(([row]) => row?.projectId),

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

  // Frees the app's slot in its project in the same statement.
  delete: (id: string, beforeCommit: (gone: AppKeys[]) => unknown = () => {}) =>
    db.transaction(async (tx) => {
      const deleted = tx.$with("deleted").as(
        tx
          .delete(apps)
          .where(eq(apps.id, id))
          .returning({
            id: apps.id,
            projectId: apps.projectId,
            publicKey: appKeyFields.publicKey.as("public_key"),
            tokenHash: appKeyFields.tokenHash.as("token_hash"),
          }),
      );
      const gone = await tx
        .with(deleted)
        .update(projects)
        .set({ appCount: sql`${projects.appCount} - 1` })
        .from(deleted)
        .where(eq(projects.id, deleted.projectId))
        .returning({
          id: deleted.id,
          publicKey: deleted.publicKey,
          tokenHash: deleted.tokenHash,
        });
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
