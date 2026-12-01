import type { AlertNotification } from "../protocol/alerting";
import {
  DELIVERY_TIMEOUT_MS,
  optionalRecord,
  optionalString,
  requireString,
} from "./helpers";
import { metricLabel } from "../domain/alerting/notifications";

export async function sendPagerDuty(
  notification: AlertNotification,
  config: Record<string, unknown>,
): Promise<void> {
  const response = await fetch("https://events.pagerduty.com/v2/enqueue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    body: JSON.stringify({
      routing_key: requireString(config, "routing_key", "pagerduty"),
      event_action: "trigger",
      payload: {
        summary: notification.title,
        source: notification.ruleName,
        severity:
          optionalString(config, "severity") ??
          { critical: "critical", warning: "error", info: "warning" }[
            notification.severity
          ],
        timestamp: notification.occurredAt,
        custom_details: {
          message: notification.message,
          trigger: notification.trigger,
          metric: metricLabel(notification),
          value: notification.value,
          threshold: notification.threshold,
          issue: notification.issue?.fingerprint ?? null,
          ...optionalRecord(config, "custom_details"),
        },
      },
    }),
  });
  if (!response.ok) {
    throw new Error(
      `pagerduty events API responded with status ${response.status}`,
    );
  }
}
