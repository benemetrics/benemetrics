import { db, type DbConn } from "db";
import {
  alertChannels,
  alertRuleChannels,
  alertRules,
} from "db/schema/alerts";
import { channelWithConfigFields } from "db/schema/channel-config";
import { alertConnections } from "db/schema/alert-connections";
import { channelConfigWrites } from "./channel-config";
import type { AlertChannelType } from "backend/protocol/alerting";
import { and, count, desc, eq, exists, gt, inArray, lt, notExists, sql } from "drizzle-orm";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { whereNotNull } from "db/utils";
import { openSecret } from "db/secret-box";
import { projects, activeProjects } from "db/schema/project";

export const alertChannelDAO = {
  create: (data: { name: string; connectionId: string; projectId: string; config?: Record<string, unknown> }) => {
    const saved = db.$with("saved").as(
      db
        .insert(alertChannels)
        .select(
          db
            .select({
              name: sql<string>`${data.name}::text`.as("name"),
              type: alertConnections.type,
              projectId: projects.id,
              connectionId: alertConnections.id,
            })
            .from(projects)
            .innerJoin(alertConnections, eq(alertConnections.id, data.connectionId))
            .where(and(eq(projects.id, data.projectId), eq(projects.active, true))),
        )
        .returning(),
    );
    const { writes, config } = channelConfigWrites(saved, data.config ?? {});
    return db
      .with(saved, ...writes)
      .select({
        id: saved.id,
        name: saved.name,
        type: sql<AlertChannelType>`${saved.type}`,
        projectId: saved.projectId,
        connectionId: saved.connectionId,
        updatedAt: saved.updatedAt,
        config,
      })
      .from(saved)
      .then(([row]) => row);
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
  ) => {
    const saved = db.$with("saved").as(
      db
        .update(alertChannels)
        .set({
          name: data.name ?? alertChannels.name,
          connectionId: data.connectionId ?? alertChannels.connectionId,
          type: data.connectionId
            ? sql`${db.select({ type: alertConnections.type }).from(alertConnections).where(eq(alertConnections.id, data.connectionId))}`
            : alertChannels.type,
        })
        .where(
          and(
            eq(alertChannels.projectId, projectId),
            eq(alertChannels.id, id),
            data.connectionId
              ? exists(db.select().from(alertConnections).where(eq(alertConnections.id, data.connectionId)))
              : undefined,
          ),
        )
        .returning(),
    );
    const { writes, config: written } = channelConfigWrites(saved, config);
    return db
      .with(saved, ...writes)
      .select({
        id: saved.id,
        name: saved.name,
        type: sql<AlertChannelType>`${saved.type}`,
        projectId: saved.projectId,
        connectionId: saved.connectionId,
        updatedAt: saved.updatedAt,
        config: written,
      })
      .from(saved)
      .then(([row]) => row);
  },

  /**
   * Deletes the channel unless it is the only target of some rule (that rule
   * would silently widen to every project channel). Returns the blocking rule
   * names, or nothing when the channel is not in the project. One statement:
   * a rule PATCH that commits between its snapshot and its write can still
   * make the channel the rule's only target, and then the delete goes through.
   */
  deleteUnlessSoleTarget: (projectId: string, id: string) => {
    const blocking = db.$with("blocking").as(
      db
        .select({ name: alertRules.name })
        .from(alertRuleChannels)
        .innerJoin(alertRules, eq(alertRules.id, alertRuleChannels.ruleId))
        .where(
          inArray(
            alertRuleChannels.ruleId,
            db
              .select({ ruleId: alertRuleChannels.ruleId })
              .from(alertRuleChannels)
              .where(eq(alertRuleChannels.channelId, id)),
          ),
        )
        .groupBy(alertRuleChannels.ruleId, alertRules.name)
        .having(eq(count(), 1))
        .limit(MAX_LIMIT),
    );
    const deleted = db.$with("deleted").as(
      db
        .delete(alertChannels)
        .where(
          and(
            eq(alertChannels.projectId, projectId),
            eq(alertChannels.id, id),
            notExists(db.select({ name: blocking.name }).from(blocking)),
          ),
        )
        .returning({ id: alertChannels.id }),
    );
    return db
      .with(blocking, deleted)
      .select({
        names: sql<string[]>`coalesce(${db.select({ names: sql`jsonb_agg(${blocking.name})` }).from(blocking)}, '[]'::jsonb)`,
      })
      .from(alertChannels)
      .where(and(eq(alertChannels.projectId, projectId), eq(alertChannels.id, id)))
      .then(([row]) => row?.names);
  },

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
                exists(
                  db
                    .select({ id: projects.id })
                    .from(projects)
                    .where(and(eq(projects.id, projectId), eq(projects.active, false))),
                ),
              ),
            )
            .limit(MAX_LIMIT),
        ),
      )
      .returning({ id: alertChannels.id }),
};
