import type {
  AlertMetric,
  AlertNotification,
  AlertOperator,
} from "../../protocol/alerting";
import type { IssueSummary } from "../../protocol/issues";

export function metricLabel(
  notification: Pick<AlertNotification, "metric" | "percentile">,
): string {
  if (notification.metric === "latency" && notification.percentile != null) {
    return `latency p${notification.percentile}`;
  }
  return notification.metric ?? "metric";
}

export function buildAlertNotification(
  rule: {
    name: string;
    metric: AlertMetric;
    operator: AlertOperator;
    threshold: number;
    windowSeconds: number;
    percentile: number | null;
  },
  value: number,
  appId: string,
  occurredAt: string,
): AlertNotification {
  return {
    title: `Alert: ${rule.name}`,
    message: `${metricLabel(rule)} is ${value} (threshold ${rule.operator} ${rule.threshold}) over the last ${rule.windowSeconds}s for app ${appId}.`,
    severity: rule.metric === "fatal_count" ? "critical" : "warning",
    ruleName: rule.name,
    trigger: "threshold",
    metric: rule.metric,
    percentile: rule.percentile,
    value,
    threshold: rule.threshold,
    appId,
    occurredAt,
  };
}

export function buildIssueAlertNotification(
  ruleName: string,
  trigger: "new_issue" | "regression",
  issue: IssueSummary,
  appId: string,
  occurredAt: string,
): AlertNotification {
  return {
    title: `Alert: ${ruleName}`,
    message: `${trigger === "new_issue" ? "New issue" : "Regression"} in app ${appId}: ${issue.title}`,
    severity: "warning",
    ruleName,
    trigger,
    metric: null,
    value: null,
    threshold: null,
    issue,
    appId,
    occurredAt,
  };
}

export function buildChannelTestNotification(
  channelName: string,
): AlertNotification {
  return {
    title: `Test alert: ${channelName}`,
    message: "This is a test notification for the alert channel.",
    severity: "info",
    ruleName: channelName,
    trigger: "threshold",
    metric: null,
    value: null,
    threshold: null,
    appId: null,
    occurredAt: new Date().toISOString(),
  };
}
