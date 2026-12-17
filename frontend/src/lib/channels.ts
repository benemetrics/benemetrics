import { channelComplete } from "shared/alert-connections";
import type { ChannelType } from "@/lib/data";

export interface ChannelField {
  key: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  optional?: boolean;
}

export const channelTypes: ChannelType[] = [
  "slack",
  "email",
  "pagerduty",
  "webhook",
  "rocketchat",
  "opsgenie",
  "msteams",
  "victorops",
];

export const connectionFields: Record<ChannelType, ChannelField[]> = {
  slack: [
    { key: "token", label: "Bot token", placeholder: "xoxb-…", secret: true, optional: true },
    { key: "webhookUrl", label: "Webhook URL (instead of a token)", placeholder: "https://hooks.slack.com/…", secret: true, optional: true },
  ],
  email: [
    { key: "host", label: "SMTP host", placeholder: "smtp.example.com" },
    { key: "port", label: "SMTP port", placeholder: "587 (465 for implicit TLS)", optional: true },
    { key: "user", label: "SMTP user", placeholder: "alerts@example.com", optional: true },
    { key: "password", label: "SMTP password", placeholder: "password", secret: true, optional: true },
  ],
  pagerduty: [{ key: "routing_key", label: "Routing key", placeholder: "service integration key", secret: true }],
  webhook: [
    { key: "url", label: "Webhook URL", placeholder: "https://hooks.example.com/alerts", secret: true },
    { key: "secret", label: "Signing secret", placeholder: "shared secret", secret: true, optional: true },
  ],
  rocketchat: [{ key: "webhookUrl", label: "Webhook URL", placeholder: "https://rocket.example.com/hooks/…", secret: true }],
  opsgenie: [
    { key: "api_key", label: "API key", placeholder: "GenieKey", secret: true },
    { key: "region", label: "Region", placeholder: "us or eu", optional: true },
  ],
  msteams: [{ key: "webhookUrl", label: "Webhook URL", placeholder: "https://outlook.office.com/webhook/…", secret: true }],
  victorops: [
    { key: "api_key", label: "API key", placeholder: "VictorOps API key", secret: true },
    { key: "routing_key", label: "Routing key", placeholder: "routing key", secret: true },
  ],
};

export const channelFields: Record<ChannelType, ChannelField[]> = {
  slack: [{ key: "channel", label: "Channel", placeholder: "#alerts (needed with a bot token)", optional: true }],
  email: [
    { key: "from", label: "From", placeholder: "alerts@example.com" },
    { key: "to", label: "To", placeholder: "oncall@example.com" },
  ],
  pagerduty: [],
  webhook: [],
  rocketchat: [],
  opsgenie: [{ key: "priority", label: "Priority", placeholder: "P2", optional: true }],
  msteams: [],
  victorops: [],
};

export function channelVerified(type: ChannelType, config: Record<string, unknown>, hasConnection: boolean): boolean {
  return hasConnection && channelComplete(type, config);
}

export function channelTarget(type: ChannelType, config: Record<string, unknown>, connectionName?: string): string {
  const value = (key: string) => (typeof config[key] === "string" ? config[key].trim() : "");
  switch (type) {
    case "slack":
      return value("channel") ? `#${value("channel").replace(/^#/, "")}` : "channel not set";
    case "email":
      return value("to") || "recipient not set";
    case "opsgenie":
      return connectionName ? `${connectionName}${value("priority") ? ` · ${value("priority")}` : ""}` : "no connection";
    default:
      return connectionName ?? "no connection";
  }
}
