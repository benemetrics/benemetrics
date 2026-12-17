import { db } from "db";
import { activeApps } from "db/schema/apps";
import { appQueryKeys } from "db/schema/app-query-keys";
import { activeProjects } from "db/schema/project";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";

export const appQueryKeyDAO = {
  rotate: async (appId: string) => {
    const token = `bmq_${crypto.randomUUID().replaceAll("-", "")}`;
    const tokenHash = Bun.SHA256.hash(token, "hex");
    const tokenPrefix = token.slice(0, 8);
    const app = db.$with("app").as(
      db
        .select({ appId: activeApps.id })
        .from(activeApps)
        .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
        .where(eq(activeApps.id, appId))
        .for("share"),
    );
    const rotated = db.$with("rotated").as(
      db
        .insert(appQueryKeys)
        .select(
          db
            .select({
              appId: app.appId,
              tokenHash: sql`${tokenHash}`.as("token_hash"),
              tokenPrefix: sql`${tokenPrefix}`.as("token_prefix"),
            })
            .from(app),
        )
        .onConflictDoUpdate({
          target: appQueryKeys.appId,
          set: { tokenHash, tokenPrefix, lastUsedAt: null },
        })
        .returning({
          oldTokenHash: sql<string | null>`old.token_hash`.as("old_token_hash"),
        }),
    );
    const [row] = await db
      .with(app, rotated)
      .select({ oldTokenHash: rotated.oldTokenHash })
      .from(rotated);
    if (!row) return undefined;
    return {
      token,
      tokenPrefix,
      lastUsedAt: null,
      oldTokenHash: row.oldTokenHash,
    };
  },

  find: (appId: string) =>
    db
      .select({
        tokenPrefix: appQueryKeys.tokenPrefix,
        lastUsedAt: appQueryKeys.lastUsedAt,
      })
      .from(appQueryKeys)
      .innerJoin(activeApps, eq(activeApps.id, appQueryKeys.appId))
      .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
      .where(eq(appQueryKeys.appId, appId))
      .then(([row]) => row),

  revoke: (appId: string) =>
    db
      .delete(appQueryKeys)
      .where(eq(appQueryKeys.appId, appId))
      .returning({ tokenHash: appQueryKeys.tokenHash })
      .then(([row]) => row),

  authenticate: async (tokenHash: string) => {
    const hit = db.$with("hit").as(
      db
        .select({ appId: appQueryKeys.appId, projectId: activeApps.projectId })
        .from(appQueryKeys)
        .innerJoin(activeApps, eq(activeApps.id, appQueryKeys.appId))
        .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
        .where(eq(appQueryKeys.tokenHash, tokenHash)),
    );
    const touched = db.$with("touched").as(
      db
        .update(appQueryKeys)
        .set({ lastUsedAt: sql`now()` })
        .where(
          and(
            inArray(appQueryKeys.appId, db.select({ id: hit.appId }).from(hit)),
            or(
              isNull(appQueryKeys.lastUsedAt),
              lt(appQueryKeys.lastUsedAt, sql`now() - interval '1 minute'`),
            ),
          ),
        )
        .returning({ appId: appQueryKeys.appId }),
    );
    const [row] = await db.with(hit, touched).select().from(hit);
    return row;
  },
};
