import { db, type DbConn } from "db";
import {
  alertRules,
  alertRuleChannels,
  type AlertRuleInsert,
  alertRulePublicFields,
} from "db/schema/alerts";
import { apps } from "db/schema/apps";
import type { AlertTrigger } from "backend/protocol/alerting";
import {
  and,
  desc,
  eq,
  gt,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { one, whereNotNull } from "db/utils";

// The rule with its target channels: their ids for the evaluator, and named
// for the alerts page, which then needs no channel list to show them. A
// rule targets at most 100 (ruleFields).
const alertRuleWithChannels = {
  ...alertRulePublicFields,
  channelIds: sql<
    string[]
  >`coalesce(jsonb_agg(${alertRuleChannels.channelId} order by ${alertRuleChannels.channelId}) filter (where ${alertRuleChannels.channelId} is not null), '[]'::jsonb)`,
  channels: sql<{ id: string; name: string }[]>`coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.name, c.id)
    from alert_rule_channels rc join alert_channels c on c.id = rc.channel_id
    where rc.rule_id = alert_rules.id
  ), '[]'::jsonb)`,
};

function selectRulesWithChannels(where?: SQL, conn: DbConn = db) {
  return conn
    .select(alertRuleWithChannels)
    .from(alertRules)
    .leftJoin(alertRuleChannels, eq(alertRuleChannels.ruleId, alertRules.id))
    .where(where)
    .groupBy(alertRules.id);
}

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
  await conn
    .insert(alertRuleChannels)
    .values(unique.map((channelId) => ({ ruleId, channelId })));
}

export const alertRuleDAO = {
  create: async (data: Omit<AlertRuleInsert, "id">, channelIds: string[]) => {
    const { id } = await db.transaction(async (tx) => {
      const row = one(
        await tx
          .insert(alertRules)
          .values(data)
          .returning({ id: alertRules.id }),
      );
      await setChannels(row.id, channelIds, tx);
      return row;
    });
    return one(await selectRulesWithChannels(eq(alertRules.id, id)).limit(1));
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

  // A deleted project's apps send no more alerts.
  listEnabled: (appId: string, trigger: AlertTrigger, conn: DbConn = db) =>
    selectRulesWithChannels(
      and(
        eq(alertRules.appId, appId),
        eq(alertRules.trigger, trigger),
        eq(alertRules.isEnabled, true),
        sql`exists (select 1 from apps a join projects p on p.id = a.project_id
          where a.id = ${appId})`,
      ),
      conn,
    ),

  // The sweeper: a page of the apps with an enabled threshold rule (up to
  // 200, in app id order, after `after`).
  listThresholdApps: (after?: string) =>
    db
      .selectDistinct({ appId: alertRules.appId, projectId: apps.projectId })
      .from(alertRules)
      .innerJoin(apps, eq(alertRules.appId, apps.id))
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
    return (await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(alertRules)
        .where(and(eq(alertRules.appId, appId), eq(alertRules.id, id)))
        .for("update");
      if (!current) return false;
      await tx
        .update(alertRules)
        .set(build(current))
        .where(eq(alertRules.id, id));
      if (channelIds !== undefined) await setChannels(id, channelIds, tx);
      return true;
    }))
      ? alertRuleDAO.findById(id)
      : undefined;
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
