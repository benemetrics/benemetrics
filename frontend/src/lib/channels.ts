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

export const channelFields: Record<ChannelType, ChannelField[]> = {
  slack: [
    { key: "token", label: "Bot token", placeholder: "xoxb-…", secret: true },
    { key: "channel", label: "Channel", placeholder: "#alerts" },
  ],
  email: [
    { key: "host", label: "SMTP host", placeholder: "smtp.example.com" },
    { key: "from", label: "From", placeholder: "alerts@example.com" },
    { key: "to", label: "To", placeholder: "oncall@example.com" },
    { key: "port", label: "SMTP port", placeholder: "587 (465 for implicit TLS)", optional: true },
    { key: "user", label: "SMTP user", placeholder: "alerts@example.com", optional: true },
    {
      key: "password",
      label: "SMTP password",
      placeholder: "password",
      secret: true,
      optional: true,
    },
  ],
  pagerduty: [
    {
      key: "routing_key",
      label: "Routing key",
      placeholder: "service integration key",
      secret: true,
    },
  ],
  webhook: [{ key: "url", label: "Webhook URL", placeholder: "https://hooks.example.com/alerts" }],
  rocketchat: [
    {
      key: "webhookUrl",
      label: "Webhook URL",
      placeholder: "https://rocket.example.com/hooks/…",
      secret: true,
    },
  ],
  opsgenie: [
    { key: "api_key", label: "API key", placeholder: "GenieKey", secret: true },
    { key: "priority", label: "Priority", placeholder: "P2", optional: true },
    { key: "region", label: "Region", placeholder: "us or eu", optional: true },
  ],
  msteams: [
    {
      key: "webhookUrl",
      label: "Webhook URL",
      placeholder: "https://outlook.office.com/webhook/…",
      secret: true,
    },
  ],
  victorops: [
    { key: "api_key", label: "API key", placeholder: "VictorOps API key", secret: true },
    { key: "routing_key", label: "Routing key", placeholder: "routing key" },
  ],
};

function valueOf(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  return typeof value === "string" ? value.trim() : "";
}

function mask(value: string): string {
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 6)}…`;
}

/**
 * Fills redacted-but-configured secrets with a placeholder so the existing
 * display/verification logic treats "saved, value hidden" as present. The
 * placeholder never leaves the UI: submits omit untouched secrets.
 */
function withConfiguredSecrets(
  type: ChannelType,
  config: Record<string, unknown>,
  secretsConfigured: readonly string[] = [],
): Record<string, unknown> {
  const filled: Record<string, unknown> = { ...(config ?? {}) };
  for (const field of channelFields[type] ?? []) {
    if (
      field.secret &&
      !(field.key in filled) &&
      secretsConfigured.includes(field.key)
    ) {
      filled[field.key] = "••••";
    }
  }
  return filled;
}

export function channelVerified(
  type: ChannelType,
  config: Record<string, unknown>,
  secretsConfigured: readonly string[] = [],
): boolean {
  const effective = withConfiguredSecrets(type, config, secretsConfigured);
  return channelFields[type]
    .filter((field) => !field.optional)
    .every((field) => valueOf(effective, field.key).length > 0);
}

export function channelTarget(
  type: ChannelType,
  config: Record<string, unknown>,
  secretsConfigured: readonly string[] = [],
): string {
  const effective = withConfiguredSecrets(type, config, secretsConfigured);
  switch (type) {
    case "slack": {
      const channel = valueOf(effective, "channel");
      return channel ? `#${channel.replace(/^#/, "")}` : "channel not set";
    }
    case "email":
      return valueOf(effective, "to") || "recipient not set";
    case "pagerduty": {
      const key = valueOf(effective, "routing_key");
      return key ? `service ${mask(key)}` : "routing key not set";
    }
    case "webhook":
      return valueOf(effective, "url") || "URL not set";
    case "rocketchat":
    case "msteams": {
      const url = valueOf(effective, "webhookUrl");
      return url ? mask(url) : "URL not set";
    }
    case "opsgenie": {
      const key = valueOf(effective, "api_key");
      const priority = valueOf(effective, "priority");
      return key ? `api key ${mask(key)}${priority ? ` · ${priority}` : ""}` : "api key not set";
    }
    case "victorops": {
      const key = valueOf(effective, "api_key");
      const routing = valueOf(effective, "routing_key");
      return key ? `api key ${mask(key)}${routing ? ` · ${routing}` : ""}` : "api key not set";
    }
  }
}
