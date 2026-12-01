import type { AlertNotification } from "../protocol/alerting";
import { DELIVERY_TIMEOUT_MS, requireString } from "./helpers";
import { fetchEgress } from "../domain/egress";

export async function sendMsTeams(
  notification: AlertNotification,
  config: Record<string, unknown>,
): Promise<void> {
  const response = await fetchEgress(
    requireString(config, "webhookUrl", "msteams"),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      body: JSON.stringify({
        type: "message",
        attachments: [
          {
            contentType: "application/vnd.microsoft.card.adaptive",
            content: {
              type: "AdaptiveCard",
              body: [
                {
                  type: "TextBlock",
                  size: "Medium",
                  weight: "Bolder",
                  text: notification.title,
                },
                { type: "TextBlock", wrap: true, text: notification.message },
              ],
            },
          },
        ],
      }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `microsoft teams webhook responded with status ${response.status}`,
    );
  }
}
