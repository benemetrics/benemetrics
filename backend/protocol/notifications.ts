import type { AlertChannelType, AlertNotification } from "./alerting";

export interface NotificationDelivery {
  notification: AlertNotification;
  channel: { id: string; name: string; type: AlertChannelType };
}
