import type { AlertNotification } from "../protocol/alerting";
import {
  DELIVERY_TIMEOUT_MS,
  optionalString,
  optionalStringList,
  requireString,
} from "./helpers";
import { metricLabel } from "../domain/alerting/notifications";

export async function sendOpsgenie(
  notification: AlertNotification,
  config: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(
    `https://${config.region === "eu" ? "api.eu.opsgenie.com" : "api.opsgenie.com"}/v2/alerts`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `GenieKey ${requireString(config, "api_key", "opsgenie")}`,
      },
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      body: JSON.stringify({
        message: notification.title,
        description: notification.message,
        source: notification.ruleName,
        priority:
          optionalString(config, "priority") ??
          { critical: "P1", warning: "P2", info: "P3" }[notification.severity],
        responders: Array.isArray(config.responders)
          ? config.responders
          : undefined,
        tags: optionalStringList(config, "tags"),
        details: {
          trigger: notification.trigger,
          metric: metricLabel(notification),
          value: String(notification.value),
          threshold: String(notification.threshold),
          issue: notification.issue?.fingerprint ?? "",
          occurredAt: notification.occurredAt,
        },
      }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `opsgenie alerts API responded with status ${response.status}`,
    );
  }
}
