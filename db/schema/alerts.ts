import {
  pgTable,
  text,
  integer,
  real,
  index,
  uuid,
  boolean,
  jsonb,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import { apps } from "./apps";
import { projects } from "./project";
import type {
  AlertChannelType,
  AlertMetric,
  AlertOperator,
  AlertTrigger,
} from "backend/protocol/alerting";

export const alertChannels = pgTable(
  "alert_channels",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    name: text("name").notNull(),
    type: text("type").notNull(),
    config: jsonb("config")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, {
        onDelete: "cascade",
      }),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  (table) => [index().on(table.projectId)],
);

export type AlertChannelInsert = Omit<
  typeof alertChannels.$inferInsert,
  "updatedAt"
>;

export const channelPublicFields = {
  id: alertChannels.id,
  name: alertChannels.name,
  type: sql<AlertChannelType>`${alertChannels.type}`,
  projectId: alertChannels.projectId,
  updatedAt: alertChannels.updatedAt,
};

/**
 * Full row for delivery internals. API responses must pass through
 * `redactChannelConfig` first.
 */
export const channelWithConfigFields = {
  ...channelPublicFields,
  config: alertChannels.config,
};

export const alertRules = pgTable(
  "alert_rules",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    name: text("name").notNull(),
    trigger: text("trigger").notNull().default("threshold"),
    metric: text("metric"),
    operator: text("operator"),
    threshold: real("threshold"),
    windowSeconds: integer("window_seconds"),
    measurement: text("measurement"),
    percentile: real("percentile"),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    isEnabled: boolean("is_enabled").notNull().default(true),
    lastTriggeredAt: isoTimestamp("last_triggered_at"),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  (table) => [index().on(table.appId)],
);

export type AlertRuleInsert = typeof alertRules.$inferInsert;

export const alertRulePublicFields = {
  id: alertRules.id,
  name: alertRules.name,
  trigger: sql<AlertTrigger>`${alertRules.trigger}`,
  metric: sql<AlertMetric | null>`${alertRules.metric}`,
  operator: sql<AlertOperator | null>`${alertRules.operator}`,
  threshold: alertRules.threshold,
  windowSeconds: alertRules.windowSeconds,
  measurement: alertRules.measurement,
  percentile: alertRules.percentile,
  appId: alertRules.appId,
  isEnabled: alertRules.isEnabled,
  lastTriggeredAt: alertRules.lastTriggeredAt,
  updatedAt: alertRules.updatedAt,
};

export const alertRuleChannels = pgTable(
  "alert_rule_channels",
  {
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => alertRules.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => alertChannels.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.ruleId, table.channelId] }),
    index().on(table.channelId),
  ],
);
