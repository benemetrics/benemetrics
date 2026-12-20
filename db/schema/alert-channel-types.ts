import { pgTable, uuid, text, jsonb } from "drizzle-orm/pg-core";
import type { AlertChannelType } from "backend/protocol/alerting";
import { alertChannels } from "./alerts";

export const slackChannel = pgTable("alert_channel_slack", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  channel: text("channel"),
});

export const emailChannel = pgTable("alert_channel_email", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  from: text("from"),
  to: text("to"),
});

export const pagerdutyChannel = pgTable("alert_channel_pagerduty", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  severity: text("severity"),
  custom_details: jsonb("custom_details"),
});

export const webhookChannel = pgTable("alert_channel_webhook", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
});

export const rocketchatChannel = pgTable("alert_channel_rocketchat", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
});

export const opsgenieChannel = pgTable("alert_channel_opsgenie", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  priority: text("priority"),
  responders: jsonb("responders"),
  tags: jsonb("tags"),
});

export const msteamsChannel = pgTable("alert_channel_msteams", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
});

export const victoropsChannel = pgTable("alert_channel_victorops", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  message_type: text("message_type"),
  entity_display_name: text("entity_display_name"),
});


export const channelTables = {
  slack: slackChannel,
  email: emailChannel,
  pagerduty: pagerdutyChannel,
  webhook: webhookChannel,
  rocketchat: rocketchatChannel,
  opsgenie: opsgenieChannel,
  msteams: msteamsChannel,
  victorops: victoropsChannel,
} satisfies Record<AlertChannelType, unknown>;
