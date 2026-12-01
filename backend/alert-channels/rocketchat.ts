import type { AlertNotification } from "../protocol/alerting";
import { DELIVERY_TIMEOUT_MS, formatChatText, requireString } from "./helpers";
import { fetchEgress } from "../domain/egress";
import { metricLabel } from "../domain/alerting/notifications";

export async function sendRocketChat(
  notification: AlertNotification,
  config: Record<string, unknown>,
): Promise<void> {
  const response = await fetchEgress(
    requireString(config, "webhookUrl", "rocketchat"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      body: JSON.stringify({
        text: formatChatText(notification),
        attachments: [
          {
            color: { critical: "danger", warning: "warning", info: "good" }[
              notification.severity
            ],
            title: notification.title,
            text: notification.message,
            fields: (notification.metric !== null
              ? [
                  {
                    title: "Metric",
                    value: `${metricLabel(notification)} = ${notification.value}`,
                  },
                  { title: "Threshold", value: String(notification.threshold) },
                ]
              : notification.issue
                ? [
                    { title: "Issue", value: notification.issue.fingerprint },
                    { title: "Trigger", value: notification.trigger },
                  ]
                : []
            ).map((field) => ({ ...field, short: true })),
          },
        ],
      }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `rocket.chat webhook responded with status ${response.status}`,
    );
  }
}
