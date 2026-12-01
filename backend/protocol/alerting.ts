import type { IssueSummary } from "./issues";

export type AlertChannelType =
  | "email"
  | "webhook"
  | "slack"
  | "rocketchat"
  | "pagerduty"
  | "opsgenie"
  | "msteams"
  | "victorops";

export type AlertMetric =
  "event_count" | "error_count" | "fatal_count" | "new_issue_count" | "latency";

export type AlertOperator = "gt" | "lt";

export type AlertTrigger = "threshold" | "new_issue" | "regression";

export type AlertSeverity = "info" | "warning" | "critical";

export interface AlertNotification {
  title: string;
  message: string;
  severity: AlertSeverity;
  ruleName: string;
  trigger: AlertTrigger;
  metric: AlertMetric | null;
  percentile?: number | null;
  value: number | null;
  threshold: number | null;
  issue?: IssueSummary;
  appId: string | null;
  occurredAt: string;
}
