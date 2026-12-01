import type { AlertNotification } from "../protocol/alerting";
import { DELIVERY_TIMEOUT_MS, optionalRecord, requireString } from "./helpers";
import { fetchEgress } from "../domain/egress";
import { createHmac } from "node:crypto";

export async function sendWebhook(
  notification: AlertNotification,
  config: Record<string, unknown>,
): Promise<void> {
  const url = requireString(config, "url", "webhook");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  for (const [name, value] of Object.entries(
    optionalRecord(config, "headers") ?? {},
  )) {
    if (typeof value === "string") headers[name] = value;
  }
  const body = JSON.stringify(notification);
  // A shared secret signs the body (Sentry's scheme): an HMAC-SHA256 over
  // `<unix seconds>.<body>`, sent as `t=<unix seconds>,v1=<hex digest>`.
  const secret = config.secret;
  if (typeof secret === "string" && secret.length > 0) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    headers["X-Sentry-Hook-Timestamp"] = timestamp;
    headers["X-Sentry-Hook-Signature"] = `t=${timestamp},v1=${createHmac(
      "sha256",
      secret,
    )
      .update(`${timestamp}.${body}`)
      .digest("hex")}`;
  }
  // The URL stays out of errors: they reach the logs, and webhook URLs often
  // embed tokens. The host is enough to locate a failure.
  const host = URL.parse(url)?.host ?? "invalid URL";
  let response: Response;
  try {
    response = await fetchEgress(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(
      `webhook ${host} failed to connect: ${err instanceof Error ? err.message : err}`,
    );
  }
  if (!response.ok) {
    throw new Error(`webhook ${host} responded with status ${response.status}`);
  }
}
