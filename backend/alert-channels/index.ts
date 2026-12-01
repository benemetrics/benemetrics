import type { AlertChannelType, AlertNotification } from "../protocol/alerting";
import { sendEmail } from "./email";
import { sendMsTeams } from "./msteams";
import { sendOpsgenie } from "./opsgenie";
import { sendPagerDuty } from "./pagerduty";
import { sendRocketChat } from "./rocketchat";
import { sendSlack } from "./slack";
import { sendVictorOps } from "./victorops";
import { sendWebhook } from "./webhook";

export const notifiers: Record<
  AlertChannelType,
  (
    notification: AlertNotification,
    config: Record<string, unknown>,
  ) => Promise<void>
> = {
  webhook: sendWebhook,
  slack: sendSlack,
  rocketchat: sendRocketChat,
  email: sendEmail,
  pagerduty: sendPagerDuty,
  opsgenie: sendOpsgenie,
  msteams: sendMsTeams,
  victorops: sendVictorOps,
};
