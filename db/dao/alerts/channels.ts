import { db, type DbConn } from "db";
import {
  alertChannels,
  alertRuleChannels,
  alertRules,
  channelWithConfigFields,
  type AlertChannelInsert,
} from "db/schema/alerts";
import type { AlertChannelType } from "backend/protocol/alerting";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { whereNotNull } from "db/utils";

export const alertChannelDAO = {
  create: async (data: Omit<AlertChannelInsert, "id">) => {
    const [created] = await db
      .insert(alertChannels)
      .values(data)
      .returning(channelWithConfigFields);
    return created;
  },

  findById: (id: string) =>
    db
      .select(channelWithConfigFields)
      .from(alertChannels)
      .where(eq(alertChannels.id, id))
      .limit(1)
      .then(([row]) => row),

  findInProject: (projectId: string, id: string) =>
    db
      .select(channelWithConfigFields)
      .from(alertChannels)
      .where(
        and(eq(alertChannels.projectId, projectId), eq(alertChannels.id, id)),
      )
      .limit(1)
      .then(([row]) => row),

  findExistingIds: (projectId: string, ids: string[]) =>
    db
      .select({ id: alertChannels.id })
      .from(alertChannels)
      .where(
        and(
          eq(alertChannels.projectId, projectId),
          inArray(alertChannels.id, ids),
        ),
      ),

  // Same type: merge, so omitted keys keep their stored values and a client
  // that never saw the secrets cannot wipe them ("" clears). A type change
  // replaces the config: the old type's secrets would not be redacted under
  // the new type's keys. Merged in SQL (SET reads the stored row) so
  // concurrent PATCHes never overwrite each other's config. `::text` first:
  // Bun SQL would JSON-encode a string bound straight to jsonb.
  update: (
    projectId: string,
    id: string,
    {
      config = {},
      ...data
    }: { name?: string; type?: string; config?: Record<string, unknown> },
  ) =>
    db
      .update(alertChannels)
      .set({
        ...data,
        config: sql`CASE WHEN ${data.type ?? null}::text <> ${alertChannels.type}
          THEN ${JSON.stringify(config)}::text::jsonb
          ELSE ${alertChannels.config} || ${JSON.stringify(config)}::text::jsonb END`,
      })
      .where(
        and(eq(alertChannels.projectId, projectId), eq(alertChannels.id, id)),
      )
      .returning(channelWithConfigFields)
      .then(([row]) => row),

  /**
   * Deletes the channel unless it is the only target of some rule (that rule
   * would silently widen to every project channel). Returns the blocking rule
   * names. The channel row lock makes a concurrent rule PATCH that targets
   * this channel wait, then fail on the foreign key, instead of racing the
   * check.
   */
  deleteUnlessSoleTarget: (projectId: string, id: string) =>
    db.transaction(async (tx) => {
      const [channel] = await tx
        .select({ id: alertChannels.id })
        .from(alertChannels)
        .where(
          and(eq(alertChannels.projectId, projectId), eq(alertChannels.id, id)),
        )
        .for("update");
      if (!channel) return undefined;
      const blocking = await tx
        .select({ name: alertRules.name })
        .from(alertRuleChannels)
        .innerJoin(alertRules, eq(alertRules.id, alertRuleChannels.ruleId))
        .where(
          inArray(
            alertRuleChannels.ruleId,
            tx
              .select({ ruleId: alertRuleChannels.ruleId })
              .from(alertRuleChannels)
              .where(eq(alertRuleChannels.channelId, id)),
          ),
        )
        .groupBy(alertRuleChannels.ruleId, alertRules.name)
        .having(sql`count(*) = 1`);
      if (blocking.length === 0)
        await tx.delete(alertChannels).where(eq(alertChannels.id, id));
      return blocking.map((rule) => rule.name);
    }),

  list: (projectId: string, page: { cursor?: string; limit?: number }) =>
    db
      .select(channelWithConfigFields)
      .from(alertChannels)
      .where(
        and(
          eq(alertChannels.projectId, projectId),
          whereNotNull(lt, alertChannels.id, page.cursor),
        ),
      )
      .orderBy(desc(alertChannels.id))
      .limit(cursorLimit(page.limit)),

  listIdentities: (projectId: string, conn: DbConn = db) =>
    conn
      .select({
        id: alertChannels.id,
        name: alertChannels.name,
        type: sql<AlertChannelType>`${alertChannels.type}`,
      })
      .from(alertChannels)
      .where(eq(alertChannels.projectId, projectId)),
};
