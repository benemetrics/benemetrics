import { db } from "db";
import { apps, appPublicFields, type AppInsert } from "db/schema/apps";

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
      .limit(1)
      .then(([row]) => row),

  findByPublicKey: (publicKey: string) =>
    db
      .select(appPublicFields)
      .from(apps)
      .where(eq(apps.publicKey, publicKey))
      .limit(1)
      .then(([row]) => row),

  update: (
    id: string,
    data: Partial<
      Pick<AppInsert, "name" | "platform" | "logConfig" | "scrapeConfig">
    >,
  ) =>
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

  listScrapeTargets: () =>
    db
      .select({
        id: apps.id,
        projectId: apps.projectId,
        scrapeConfig: apps.scrapeConfig,
      })
      .from(apps)
      .where(isNotNull(apps.scrapeConfig)),

  rotatePublicKey: (id: string) =>
    db
      .update(apps)
      .set({ publicKey: sql`gen_random_uuid()` })
      .where(eq(apps.id, id))
      // `old.` (Postgres 18) reads the row this very update replaced, so
      // concurrent rotations each get the key they retired.
      .returning({
        ...appPublicFields,
        previousPublicKey: sql<string>`replace(old.public_key::text, '-', '')`,
      })
      .then(([row]) => row),

  delete: (id: string) =>
    db
      .delete(apps)
      .where(eq(apps.id, id))
      .returning(appPublicFields)
      .then(([row]) => row),
};
