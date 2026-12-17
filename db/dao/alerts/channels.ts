import { db, type DbConn } from "db";
import {
  alertChannels,
  alertRuleChannels,
  alertRules,
  channelWithConfigFields,
} from "db/schema/alerts";
import { alertConnections } from "db/schema/alert-connections";
import { writeChannelConfig, writtenChannelConfig } from "db/schema/channel-config";
import type { AlertChannelType } from "backend/protocol/alerting";
import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { whereNotNull } from "db/utils";
import { openSecret } from "db/secret-box";
import { projects, activeProjects } from "db/schema/project";

export type ChannelRow = {
  id: string;
  name: string;
  type: AlertChannelType;
  projectId: string;
  connectionId: string | null;
  updatedAt: string;
  config: Record<string, unknown>;
};

export const alertChannelDAO = {
  create: async (data: { name: string; connectionId: string; projectId: string; config?: Record<string, unknown> }) => {
    const [created] = await db.execute<ChannelRow>(sql`with saved as (
      insert into alert_channels (name, type, project_id, connection_id)
        select ${data.name}, c.type, p.id, c.id from active_projects p
          join alert_connections c on c.id = ${data.connectionId}::uuid
          where p.id = ${data.projectId}::uuid for share of p
        returning *
    ), ${writeChannelConfig(data.config ?? {})}
    select saved.id, saved.name, saved.type, saved.project_id as "projectId", saved.connection_id as "connectionId", to_char(saved.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt", ${writtenChannelConfig()} as config from saved`);
    return created;
  },

  findById: (id: string) =>
    db
      .select({ ...channelWithConfigFields, connectionConfig: alertConnections.config, connectionSecrets: alertConnections.secrets })
      .from(alertChannels)
      .innerJoin(activeProjects, eq(activeProjects.id, alertChannels.projectId))
      .leftJoin(alertConnections, eq(alertConnections.id, alertChannels.connectionId))
      .where(eq(alertChannels.id, id))
      .limit(1)
      .then(([row]) => {
        if (!row) return undefined;
        const { connectionConfig, connectionSecrets, ...channel } = row;
        const secrets = Object.entries(connectionSecrets ?? {}).map(([key, value]) => [key, JSON.parse(openSecret(value))]);
        return { ...channel, config: { ...connectionConfig, ...Object.fromEntries(secrets), ...channel.config } };
      }),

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
    db
      .select({ ...channelWithConfigFields, connectionConfig: alertConnections.config, connectionSecrets: alertConnections.secrets })
      .from(alertChannels)
      .innerJoin(activeProjects, eq(activeProjects.id, alertChannels.projectId))
      .leftJoin(alertConnections, eq(alertConnections.id, alertChannels.connectionId))
      .where(and(eq(alertChannels.projectId, projectId), eq(alertChannels.id, id)))
      .limit(1)
      .then(([row]) => {
        if (!row) return undefined;
        const { connectionConfig, connectionSecrets, ...channel } = row;
        const secrets = Object.entries(connectionSecrets ?? {}).map(([key, value]) => [key, JSON.parse(openSecret(value))]);
        return { ...channel, config: { ...connectionConfig, ...Object.fromEntries(secrets), ...channel.config } };
      }),

  // Same type: merge, so omitted keys keep their stored values. A connection
  // of another type replaces the config: the old type's fields would not mean
  // anything under the new type. Merged in SQL (SET reads the stored row) so
  // concurrent PATCHes never overwrite each other's config. `::text` first:
  // Bun SQL would JSON-encode a string bound straight to jsonb.
  update: (
    projectId: string,
    id: string,
    {
      config = {},
      ...data
    }: { name?: string; connectionId?: string; config?: Record<string, unknown> },
  ) => db.execute<ChannelRow>(sql`with saved as (
    update alert_channels set name = coalesce(${data.name ?? null}, name),
      connection_id = coalesce(${data.connectionId ?? null}::uuid, connection_id),
      type = coalesce((select type from alert_connections where id = ${data.connectionId ?? null}::uuid), type),
      updated_at = now()
    where project_id = ${projectId}::uuid and id = ${id}::uuid
      and (${data.connectionId ?? null}::uuid is null or exists (select 1 from alert_connections where id = ${data.connectionId ?? null}::uuid))
    returning *
  ), ${writeChannelConfig(config)}
  select saved.id, saved.name, saved.type, saved.project_id as "projectId", saved.connection_id as "connectionId", to_char(saved.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt", ${writtenChannelConfig()} as config from saved`).then(([row]) => row),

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
