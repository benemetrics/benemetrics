import { pgTable, uuid, text, jsonb, integer } from "drizzle-orm/pg-core";
import { alertChannels } from "./alerts";

export const slackChannel = pgTable("alert_channel_slack", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  channel: text("channel"),
});

export const slackChannelSecrets = pgTable("alert_channel_slack_secrets", {
  channelId: uuid("channel_id").primaryKey().references(() => slackChannel.channelId, { onDelete: "cascade" }),
  token: text("token"),
  webhookUrl: text("webhookUrl"),
});

export const emailChannel = pgTable("alert_channel_email", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  host: text("host"),
  from: text("from"),
  to: text("to"),
  port: integer("port"),
  user: text("user"),
});

export const emailChannelSecrets = pgTable("alert_channel_email_secrets", {
  channelId: uuid("channel_id").primaryKey().references(() => emailChannel.channelId, { onDelete: "cascade" }),
  password: text("password"),
});

export const pagerdutyChannel = pgTable("alert_channel_pagerduty", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  severity: text("severity"),
  custom_details: jsonb("custom_details"),
});

export const pagerdutyChannelSecrets = pgTable("alert_channel_pagerduty_secrets", {
  channelId: uuid("channel_id").primaryKey().references(() => pagerdutyChannel.channelId, { onDelete: "cascade" }),
  routing_key: text("routing_key"),
});

export const webhookChannel = pgTable("alert_channel_webhook", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  url: text("url"),
});

export const webhookChannelSecrets = pgTable("alert_channel_webhook_secrets", {
  channelId: uuid("channel_id").primaryKey().references(() => webhookChannel.channelId, { onDelete: "cascade" }),
  secret: text("secret"),
  headers: jsonb("headers"),
});

export const rocketchatChannel = pgTable("alert_channel_rocketchat", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
});

export const rocketchatChannelSecrets = pgTable("alert_channel_rocketchat_secrets", {
  channelId: uuid("channel_id").primaryKey().references(() => rocketchatChannel.channelId, { onDelete: "cascade" }),
  webhookUrl: text("webhookUrl"),
});

export const opsgenieChannel = pgTable("alert_channel_opsgenie", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  priority: text("priority"),
  region: text("region"),
  responders: jsonb("responders"),
  tags: jsonb("tags"),
});

export const opsgenieChannelSecrets = pgTable("alert_channel_opsgenie_secrets", {
  channelId: uuid("channel_id").primaryKey().references(() => opsgenieChannel.channelId, { onDelete: "cascade" }),
  api_key: text("api_key"),
});

export const msteamsChannel = pgTable("alert_channel_msteams", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
});

export const msteamsChannelSecrets = pgTable("alert_channel_msteams_secrets", {
  channelId: uuid("channel_id").primaryKey().references(() => msteamsChannel.channelId, { onDelete: "cascade" }),
  webhookUrl: text("webhookUrl"),
});

export const victoropsChannel = pgTable("alert_channel_victorops", {
  channelId: uuid("channel_id").primaryKey().references(() => alertChannels.id, { onDelete: "cascade" }),
  routing_key: text("routing_key"),
  message_type: text("message_type"),
  entity_display_name: text("entity_display_name"),
});

export const victoropsChannelSecrets = pgTable("alert_channel_victorops_secrets", {
  channelId: uuid("channel_id").primaryKey().references(() => victoropsChannel.channelId, { onDelete: "cascade" }),
  api_key: text("api_key"),
});
