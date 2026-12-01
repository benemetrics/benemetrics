import nodemailer from "nodemailer";
import type { AlertNotification } from "../protocol/alerting";
import {
  DELIVERY_TIMEOUT_MS,
  detailLine,
  optionalString,
  requireString,
} from "./helpers";
import { assertSafeEgressHost } from "../domain/egress";

export async function sendEmail(
  notification: AlertNotification,
  config: Record<string, unknown>,
): Promise<void> {
  const host = requireString(config, "host", "email");
  const from = requireString(config, "from", "email");
  const to = requireString(config, "to", "email");
  const user = optionalString(config, "user");
  const pass = optionalString(config, "password");
  const port = Number(config.port) || 587;

  // Writer-controlled host: resolve before connecting so link-local and
  // other disallowed addresses fail closed instead of dialling out.
  await assertSafeEgressHost(host);

  await nodemailer
    .createTransport({
      host,
      port,
      // 465 is implicit TLS; other ports upgrade with STARTTLS.
      secure: port === 465,
      connectionTimeout: DELIVERY_TIMEOUT_MS,
      greetingTimeout: DELIVERY_TIMEOUT_MS,
      socketTimeout: DELIVERY_TIMEOUT_MS,
      ...(user && pass ? { auth: { user, pass } } : {}),
    })
    .sendMail({
      from,
      to: to
        .split(",")
        .map((address) => address.trim())
        .filter(Boolean),
      subject: notification.title,
      text: [
        notification.message,
        `severity: ${notification.severity}`,
        `rule: ${notification.ruleName}`,
        detailLine(notification),
        `occurred at: ${notification.occurredAt}`,
      ]
        .filter((line) => line !== null)
        .join("\n"),
    });
}
