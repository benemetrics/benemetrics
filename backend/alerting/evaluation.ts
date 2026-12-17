import type { DbConn } from "db";
import { metricsDAO } from "clickhouse";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { issueDAO } from "db/dao/issues";
import { pages } from "db/dao/cursor";
import { natsStream, TOPICS } from "../nats";
import type { AlertMetric, AlertNotification } from "../protocol/alerting";
import type { TrackedIssue } from "../protocol/issues";
import {
  buildAlertNotification,
  buildIssueAlertNotification,
} from "../domain/alerting/notifications";
import { observability } from "../observability";

const COOLDOWN_MS = 3_600_000;

type Rule = Awaited<ReturnType<typeof alertRuleDAO.listEnabled>>[number];

/**
 * Publishes each notification to the rule's channels or, for a rule that
 * names none, to every project channel a page at a time. False when there
 * was no channel to send to.
 *
 * The message carries the channel identity only: the consumer resolves the
 * config at delivery time, so secrets never sit in JetStream history or the
 * DLQ stream. The message id dedupes republishes of the same firing.
 */
async function deliver(
  rule: Rule,
  projectId: string,
  notifications: { notification: AlertNotification; msgID: string }[],
  conn?: DbConn,
): Promise<boolean> {
  let sent = false;
  for await (const channels of rule.channels.length > 0
    ? [rule.channels]
    : pages((after) =>
        alertChannelDAO.listIdentities(projectId, after, conn),
      )) {
    for (const { notification, msgID } of notifications)
      for (const channel of channels)
        await natsStream.publish(
          TOPICS.NOTIFY,
          JSON.stringify({ channel, notification }),
          { msgID: `${msgID}:${channel.id}` },
        );
    sent = true;
  }
  if (!sent)
    console.error(
      `[alerting] rule "${rule.name}" (${rule.id}) has no channels; skipped`,
    );
  return sent;
}

async function computeRuleValue(
  projectId: string,
  appId: string,
  metric: AlertMetric,
  windowSeconds: number,
  measurement: string | null,
  percentile: number | null,
): Promise<number | null> {
  const since = new Date(Date.now() - windowSeconds * 1000).toISOString();
  switch (metric) {
    case "event_count":
    case "error_count":
    case "fatal_count":
      return metricsDAO.count({ projectId, appId, metric, since });
    case "new_issue_count":
      return issueDAO.countNewSince(appId, since);
    case "latency":
      return metricsDAO.quantile({
        projectId,
        appId,
        metric: measurement ?? "duration",
        quantile: percentile ?? 95,
        since,
      });
  }
}

/** Fires one threshold rule when its value crosses the threshold. */
async function evaluateThresholdRule(
  rule: Rule,
  appId: string,
  projectId: string,
): Promise<void> {
  const { metric, operator, threshold, windowSeconds } = rule;
  if (
    metric === null ||
    operator === null ||
    threshold === null ||
    windowSeconds === null ||
    (rule.lastTriggeredAt &&
      Date.parse(rule.lastTriggeredAt) > Date.now() - COOLDOWN_MS)
  ) {
    return;
  }
  const value = await computeRuleValue(
    projectId,
    appId,
    metric,
    windowSeconds,
    rule.measurement,
    rule.percentile,
  );
  // A latency with no samples has no value to compare.
  if (
    value === null ||
    !(operator === "gt" ? value > threshold : value < threshold)
  ) {
    return;
  }
  const now = new Date().toISOString();
  if (
    !(await alertRuleDAO.claimFiring(
      rule.id,
      now,
      new Date(Date.now() - COOLDOWN_MS).toISOString(),
    ))
  ) {
    return;
  }
  // Released when nothing went out, so the next sweep retries the firing.
  let sent = false;
  try {
    sent = await deliver(rule, projectId, [
      {
        notification: buildAlertNotification(
          { ...rule, metric, operator, threshold, windowSeconds },
          value,
          appId,
          now,
        ),
        msgID: `${rule.id}:${now}`,
      },
    ]);
  } finally {
    if (!sent)
      await alertRuleDAO.recordTriggered(rule.id, rule.lastTriggeredAt);
  }
}

export async function evaluateThresholdRules(
  appId: string,
  projectId: string,
): Promise<void> {
  for await (const rules of pages((after) =>
    alertRuleDAO.listEnabled(appId, "threshold", after),
  ))
    for (const rule of rules)
      await evaluateThresholdRule(rule, appId, projectId).catch((err) => {
        console.error(
          `[alerting] threshold rule "${rule.name}" (${rule.id}) failed:`,
          err instanceof Error ? err.message : err,
        );
        observability.report(err);
      });
}

/**
 * Publishes the issue-trigger alerts inside the ingestion transaction (`tx`):
 * a failed publish rolls the issue state back, so the redelivered event
 * detects the issue again — at least once. The message id is stable across
 * redeliveries (issue + event receipt time), so a publish that succeeded
 * before a failed commit is deduped, while a later regression of the same
 * issue still fires.
 */
export async function fireIssueTriggerRules(
  tx: DbConn,
  scope: { appId: string; projectId: string; receivedAt: string },
  trigger: "new_issue" | "regression",
  issues: TrackedIssue[],
): Promise<void> {
  const now = new Date().toISOString();
  for await (const rules of pages((after) =>
    alertRuleDAO.listEnabled(scope.appId, trigger, after, tx),
  ))
    for (const rule of rules)
      if (
        await deliver(
          rule,
          scope.projectId,
          issues.map((issue) => ({
            notification: buildIssueAlertNotification(
              rule.name,
              trigger,
              { fingerprint: issue.fingerprint, title: issue.title },
              scope.appId,
              now,
            ),
            msgID: `${rule.id}:${issue.id}:${scope.receivedAt}`,
          })),
          tx,
        )
      )
        await alertRuleDAO.recordTriggered(rule.id, now, tx);
}
