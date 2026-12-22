import { db, type DbConn } from "db";
import {
  alertChannels,
  alertRules,
  alertRuleChannels,
  type AlertRuleInsert,
  alertRulePublicFields,
} from "db/schema/alerts";
import { activeApps, apps } from "db/schema/apps";
import { activeProjects } from "db/schema/project";
import type { AlertChannelType, AlertTrigger } from "backend/protocol/alerting";
import { QueryBuilder } from "drizzle-orm/pg-core";
import {
  and,
  desc,
  eq,
  exists,
  getColumns,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { requiredRow, whereNotNull } from "db/utils";

// The rule with its target channels: their ids for the edit form, and
// named and typed for the alerts page and the evaluator, which then need
// no channel list. A rule targets at most 100 (ruleFields); none means
// every project channel.
const alertRuleWithChannels = {
  ...alertRulePublicFields,
  channelIds: sql<
    string[]
  >`coalesce(jsonb_agg(${alertRuleChannels.channelId} order by ${alertRuleChannels.channelId}) filter (where ${alertRuleChannels.channelId} is not null), '[]'::jsonb)`,
  channels: sql<
    { id: string; name: string; type: AlertChannelType }[]
  >`coalesce(${new QueryBuilder()
    .select({
      channels: sql`jsonb_agg(jsonb_build_object('id', ${alertChannels.id}, 'name', ${alertChannels.name}, 'type', ${alertChannels.type}) order by ${alertChannels.name}, ${alertChannels.id})`,
    })
    .from(alertRuleChannels)
    .innerJoin(alertChannels, eq(alertChannels.id, alertRuleChannels.channelId))
    .where(eq(alertRuleChannels.ruleId, alertRules.id))}, '[]'::jsonb)`,
};

function selectRulesWithChannels(where?: SQL, conn: DbConn = db) {
  return conn
    .select(alertRuleWithChannels)
    .from(alertRules)
    .leftJoin(alertRuleChannels, eq(alertRuleChannels.ruleId, alertRules.id))
    .where(where)
    .groupBy(alertRules.id);
}

export class ChannelInputError extends Error {}

async function setChannels(
  ruleId: string,
  channelIds: string[],
  conn: DbConn,
): Promise<void> {
  await conn
    .delete(alertRuleChannels)
    .where(eq(alertRuleChannels.ruleId, ruleId));
  const unique = [...new Set(channelIds)];
  if (unique.length === 0) return;
  const linked = await conn
    .insert(alertRuleChannels)
    .select(
      conn
        .select({
          ruleId: sql<string>`${ruleId}::uuid`.as("rule_id"),
          channelId: alertChannels.id,
        })
        .from(alertChannels)
        .innerJoin(apps, eq(apps.projectId, alertChannels.projectId))
        .innerJoin(
          alertRules,
          and(eq(alertRules.appId, apps.id), eq(alertRules.id, ruleId)),
        )
        .where(inArray(alertChannels.id, unique)),
    )
    .returning({ channelId: alertRuleChannels.channelId });
  if (linked.length < unique.length) {
    const found = new Set(linked.map(({ channelId }) => channelId));
    throw new ChannelInputError(
      `unknown alert channel ids for this project: ${unique.filter((id) => !found.has(id)).join(", ")}`,
    );
  }
}

export const alertRuleDAO = {
  create: async (data: Omit<AlertRuleInsert, "id">, channelIds: string[]) => {
    const { id } = await db.transaction(async (tx) => {
      const row = requiredRow(
        (
          await tx
            .insert(alertRules)
            .values(data)
            .returning({ id: alertRules.id })
        )[0],
      );
      await setChannels(row.id, channelIds, tx);
      return row;
    });
    return requiredRow(
      (await selectRulesWithChannels(eq(alertRules.id, id)).limit(1))[0],
    );
  },

  findById: (id: string) =>
    selectRulesWithChannels(eq(alertRules.id, id))
      .limit(1)
      .then(([row]) => row),

  listPaged: (options: { appId: string; cursor?: string; limit?: number }) =>
    selectRulesWithChannels(
      and(
        eq(alertRules.appId, options.appId),
        whereNotNull(lt, alertRules.id, options.cursor),
      ),
    )
      .orderBy(desc(alertRules.id))
      .limit(cursorLimit(options.limit)),

  listEnabled: (
    appId: string,
    trigger: AlertTrigger,
    after?: string,
    conn: DbConn = db,
  ) =>
    selectRulesWithChannels(
      and(
        eq(alertRules.appId, appId),
        eq(alertRules.trigger, trigger),
        eq(alertRules.isEnabled, true),
        whereNotNull(gt, alertRules.id, after),
        exists(
          db
            .select({ id: activeApps.id })
            .from(activeApps)
            .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
            .where(eq(activeApps.id, appId)),
        ),
      ),
      conn,
    )
      .orderBy(alertRules.id)
      .limit(MAX_LIMIT),

  listThresholdApps: (after?: string) =>
    db
      .selectDistinct({ appId: alertRules.appId, projectId: activeApps.projectId })
      .from(alertRules)
      .innerJoin(activeApps, eq(alertRules.appId, activeApps.id))
      .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
      .where(
        and(
          eq(alertRules.trigger, "threshold"),
          eq(alertRules.isEnabled, true),
          whereNotNull(gt, alertRules.appId, after),
        ),
      )
      .orderBy(alertRules.appId)
      .limit(MAX_LIMIT),

  updateMerged: async (
    appId: string,
    id: string,
    build: (
      current: typeof alertRules.$inferSelect,
    ) => Partial<AlertRuleInsert>,
    channelIds?: string[],
  ) => {
    for (let attempt = 1; ; attempt += 1) {
      const outcome = await db.transaction(async (tx) => {
        const [read] = await tx
          .select({ ...getColumns(alertRules), version: sql<string>`xmin::text` })
          .from(alertRules)
          .where(and(eq(alertRules.appId, appId), eq(alertRules.id, id)));
        if (!read) return "gone";
        const { version, ...current } = read;
        const [saved] = await tx
          .update(alertRules)
          .set(build(current))
          .where(and(eq(alertRules.id, id), sql`xmin::text = ${version}`))
          .returning({ id: alertRules.id });
        if (!saved) return "changed";
        if (channelIds !== undefined) await setChannels(id, channelIds, tx);
        return "saved";
      });
      if (outcome === "changed" && attempt < 10) continue;
      if (outcome === "changed") throw new Error("The alert rule keeps changing");
      return outcome === "saved" ? alertRuleDAO.findById(id) : undefined;
    }
  },

  delete: (appId: string, id: string) =>
    db
      .delete(alertRules)
      .where(and(eq(alertRules.appId, appId), eq(alertRules.id, id))),

  /**
   * The threshold cooldown: claims a firing only when the rule has not fired
   * since `since`. The conditional update is atomic, so concurrent evaluators
   * cannot both fire.
   */
  claimFiring: (id: string, at: string, since: string) =>
    db
      .update(alertRules)
      .set({ lastTriggeredAt: at })
      .where(
        and(
          eq(alertRules.id, id),
          or(
            isNull(alertRules.lastTriggeredAt),
            lte(alertRules.lastTriggeredAt, since),
          ),
        ),
      )
      .returning({ id: alertRules.id })
      .then((rows) => rows.length > 0),

  recordTriggered: (id: string, at: string | null, conn: DbConn = db) =>
    conn
      .update(alertRules)
      .set({ lastTriggeredAt: at })
      .where(eq(alertRules.id, id)),
};
