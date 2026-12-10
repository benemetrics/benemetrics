import { db, type DbConn } from "db";
import {
  alertChannels,
  alertRuleChannels,
  alertRules,
  channelWithConfigFields,
} from "db/schema/alerts";
import { channelConfig, configuredSecrets, writeChannelConfig, writtenChannelConfig } from "db/schema/channel-config";
import type { AlertChannelType } from "backend/protocol/alerting";
import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { whereNotNull } from "db/utils";
import { projects } from "db/schema/project";

export const alertChannelDAO = {
  // Inserted from the project row under a share lock: a project delete
  // waits for the insert to commit (and its job then deletes the channel
  // too), and a project already deleted adds nothing (undefined, a 404).
  create: async (data: { name: string; type: string; projectId: string; config?: Record<string, unknown> }) => {
    const [created] = await db.execute<{
      id: string; name: string; type: AlertChannelType; projectId: string; updatedAt: string; config: Record<string, unknown>; secretsConfigured: string[];
    }>(sql`with saved as (
      insert into alert_channels (name, type, project_id)
        select ${data.name}, ${data.type}, id from projects where id = ${data.projectId}::uuid and active for share
        returning *
    ), ${writeChannelConfig(data.config ?? {})}
    select saved.id, saved.name, saved.type, saved.project_id as "projectId", to_char(saved.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt", ${writtenChannelConfig()} as config, ${configuredSecrets(sql`saved.id`, sql`saved.type`, true)} as "secretsConfigured" from saved`);
    return created;
  },

  // Notification delivery: a deleted project's channels deliver nothing
  // from the delete on, before its job reaches them.
  findById: (id: string) =>
    db
      .select({ ...channelWithConfigFields, config: channelConfig(sql`${alertChannels.id}`, sql`${alertChannels.type}`, true) })
      .from(alertChannels)
      .innerJoin(projects, and(eq(projects.id, alertChannels.projectId), eq(projects.active, true)))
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

  findForDelivery: (projectId: string, id: string) =>
    db.select({ ...channelWithConfigFields, config: channelConfig(sql`${alertChannels.id}`, sql`${alertChannels.type}`, true) })
      .from(alertChannels)
      .innerJoin(projects, and(eq(projects.id, alertChannels.projectId), eq(projects.active, true)))
      .where(and(eq(alertChannels.projectId, projectId), eq(alertChannels.id, id)))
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
  ) => db.execute<{
    id: string; name: string; type: AlertChannelType; projectId: string; updatedAt: string; config: Record<string, unknown>; secretsConfigured: string[];
  }>(sql`with saved as (
    update alert_channels set name = coalesce(${data.name ?? null}, name), type = coalesce(${data.type ?? null}, type), updated_at = now()
    where project_id = ${projectId}::uuid and id = ${id}::uuid returning *
  ), ${writeChannelConfig(config)}
  select saved.id, saved.name, saved.type, saved.project_id as "projectId", to_char(saved.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt", ${writtenChannelConfig()} as config, ${configuredSecrets(sql`saved.id`, sql`saved.type`, true)} as "secretsConfigured" from saved`).then(([row]) => row),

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

  // A page of the project's channels (up to 200, in id order, after
  // `after`), for a rule that targets them all.
  listIdentities: (projectId: string, after?: string, conn: DbConn = db) =>
    conn
      .select({
        id: alertChannels.id,
        name: alertChannels.name,
        type: sql<AlertChannelType>`${alertChannels.type}`,
      })
      .from(alertChannels)
      .where(
        and(
          eq(alertChannels.projectId, projectId),
          whereNotNull(gt, alertChannels.id, after),
        ),
      )
      .orderBy(alertChannels.id)
      .limit(MAX_LIMIT),

  // The project delete job's step: up to 200 of a deleted project's
  // channels, with their configuration, secrets and rule targets (cascade).
  // Returns their ids, none once all are gone; a live project's channels
  // are never taken.
  deleteByProject: (projectId: string) =>
    db
      .delete(alertChannels)
      .where(
        inArray(
          alertChannels.id,
          db
            .select({ id: alertChannels.id })
            .from(alertChannels)
            .where(
              and(
                eq(alertChannels.projectId, projectId),
                sql`exists (select 1 from ${projects} where ${projects.id} = ${projectId} and not ${projects.active})`,
              ),
            )
            .limit(MAX_LIMIT),
        ),
      )
      .returning({ id: alertChannels.id }),
};
