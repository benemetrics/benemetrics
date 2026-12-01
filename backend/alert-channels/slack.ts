import type { AlertNotification } from "../protocol/alerting";
import {
  DELIVERY_TIMEOUT_MS,
  formatChatText,
  optionalString,
  requireString,
} from "./helpers";
import { fetchEgress } from "../domain/egress";

export async function sendSlack(
  notification: AlertNotification,
  config: Record<string, unknown>,
): Promise<void> {
  const text = formatChatText(notification);
  const webhookUrl = optionalString(config, "webhookUrl");
  if (webhookUrl) {
    const response = await fetchEgress(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      body: JSON.stringify({ text }),
    });
    if (!response.ok) {
      throw new Error(`slack webhook responded with status ${response.status}`);
    }
    return;
  }

  const response = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${requireString(config, "token", "slack")}`,
    },
    signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    body: JSON.stringify({
      channel: requireString(config, "channel", "slack"),
      text,
    }),
  });
  const body = (await response.json().catch(() => ({}))) as { ok?: boolean };
  if (!response.ok || body.ok === false) {
    throw new Error(`slack chat.postMessage failed: ${JSON.stringify(body)}`);
  }
}
