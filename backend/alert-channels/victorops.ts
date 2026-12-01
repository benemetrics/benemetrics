import type { AlertNotification } from "../protocol/alerting";
import { DELIVERY_TIMEOUT_MS, optionalString, requireString } from "./helpers";

export async function sendVictorOps(
  notification: AlertNotification,
  config: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(
    `https://alert.victorops.com/integrations/generic/20131114/alert/${encodeURIComponent(requireString(config, "api_key", "victorops"))}/${encodeURIComponent(requireString(config, "routing_key", "victorops"))}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      body: JSON.stringify({
        message_type:
          optionalString(config, "message_type") ??
          { critical: "CRITICAL", warning: "WARNING", info: "INFO" }[
            notification.severity
          ],
        entity_id: notification.issue?.fingerprint ?? notification.ruleName,
        entity_display_name:
          optionalString(config, "entity_display_name") ?? notification.title,
        state_message: notification.message,
        state_start_time: Math.floor(
          Date.parse(notification.occurredAt) / 1000,
        ),
        monitoring_tool: "Benemetrics",
      }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `victorops alert API responded with status ${response.status}`,
    );
  }
}
