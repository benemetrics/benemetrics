import type { AlertChannelType, AlertNotification } from "../protocol/alerting";
import { metricLabel } from "../domain/alerting/notifications";

/** Every vendor call is bounded: the consumer delivers one message at a time. */
export const DELIVERY_TIMEOUT_MS = 10_000;

// Keys that must never leave the server in API responses: tokens, signing
// secrets, SMTP credentials and raw webhook URLs that act as bearer tokens.
// Mirrors the UI's `secret` flags (frontend/src/lib/channels.ts) plus the
// notifier-only keys the form never shows (slack incoming webhooks, webhook
// signing secret/headers). Unknown keys are echoed as-is: they are
// caller-managed metadata, not credentials the system uses.
const SECRET_CONFIG_KEYS: Record<AlertChannelType, readonly string[]> = {
  slack: ["token", "webhookUrl"],
  email: ["password"],
  pagerduty: ["routing_key"],
  webhook: ["secret", "headers"],
  rocketchat: ["webhookUrl"],
  opsgenie: ["api_key"],
  msteams: ["webhookUrl"],
  victorops: ["api_key"],
};

export function redactChannelConfig(
  type: AlertChannelType,
  config: Record<string, unknown>,
): { config: Record<string, unknown>; secretsConfigured: string[] } {
  const visible: Record<string, unknown> = {};
  const configured: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (SECRET_CONFIG_KEYS[type].includes(key)) {
      if (value !== undefined && value !== null && value !== "") {
        configured.push(key);
      }
      continue;
    }
    visible[key] = value;
  }
  return { config: visible, secretsConfigured: configured };
}

export function toChannelResponse(row: {
  id: string;
  name: string;
  type: AlertChannelType;
  projectId: string;
  config: Record<string, unknown>;
  updatedAt: string;
}) {
  return { ...row, ...redactChannelConfig(row.type, row.config) };
}

export function requireString(
  config: Record<string, unknown>,
  key: string,
  type: AlertChannelType,
): string {
  const value = config[key];
  if (typeof value !== "string" || !value) {
    throw new Error(`${type} notifier requires config.${key}`);
  }
  return value;
}

export function optionalString(
  config: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = config[key];
  return typeof value === "string" && value ? value : undefined;
}

export function optionalRecord(
  config: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = config[key];
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  return value as Record<string, unknown>;
}

export function optionalStringList(
  config: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const value = config[key];
  if (!Array.isArray(value)) return undefined;
  const list = value.map((entry) => String(entry)).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

export function detailLine(notification: AlertNotification): string | null {
  if (notification.metric !== null)
    return `metric: ${metricLabel(notification)} = ${notification.value} (threshold ${notification.threshold})`;
  if (notification.issue) return `issue: ${notification.issue.fingerprint}`;
  return null;
}

export function formatChatText(notification: AlertNotification): string {
  return [
    `${
      {
        critical: ":rotating_light:",
        warning: ":warning:",
        info: ":information_source:",
      }[notification.severity]
    } *${notification.title}*`,
    notification.message,
    detailLine(notification),
  ]
    .filter((line) => line !== null)
    .join("\n");
}
