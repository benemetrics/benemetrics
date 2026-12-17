import type { AlertChannelType } from "backend/protocol/alerting";

export const alertConnectionKeys: Record<
  AlertChannelType,
  { config: readonly string[]; secrets: readonly string[] }
> = {
  email: { config: ["host", "port", "user"], secrets: ["password"] },
  slack: { config: [], secrets: ["token", "webhookUrl"] },
  pagerduty: { config: [], secrets: ["routing_key"] },
  webhook: { config: [], secrets: ["url", "secret", "headers"] },
  rocketchat: { config: [], secrets: ["webhookUrl"] },
  opsgenie: { config: ["region"], secrets: ["api_key"] },
  msteams: { config: [], secrets: ["webhookUrl"] },
  victorops: { config: [], secrets: ["api_key", "routing_key"] },
};

export const alertChannelKeys: Record<AlertChannelType, readonly string[]> = {
  email: ["from", "to"],
  slack: ["channel"],
  pagerduty: ["severity", "custom_details"],
  webhook: [],
  rocketchat: [],
  opsgenie: ["priority", "responders", "tags"],
  msteams: [],
  victorops: ["message_type", "entity_display_name"],
};

export const requiredConnection: Record<AlertChannelType, string[][]> = {
  email: [["host"]],
  slack: [["token", "webhookUrl"]],
  pagerduty: [["routing_key"]],
  webhook: [["url"]],
  rocketchat: [["webhookUrl"]],
  opsgenie: [["api_key"]],
  msteams: [["webhookUrl"]],
  victorops: [["api_key"], ["routing_key"]],
};

const requiredChannel: Partial<Record<AlertChannelType, string[]>> = {
  email: ["from", "to"],
};

const filled = (values: Record<string, unknown>, key: string) =>
  typeof values[key] === "string" && values[key].trim() !== "";

export const connectionComplete = (type: AlertChannelType, values: Record<string, unknown>) =>
  requiredConnection[type].every((anyOf) => anyOf.some((key) => filled(values, key)));

export const channelComplete = (type: AlertChannelType, config: Record<string, unknown>) =>
  (requiredChannel[type] ?? []).every((key) => filled(config, key));
