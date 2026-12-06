import type { DbConn } from "db";
import { metricsDAO } from "clickhouse";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { issueDAO } from "db/dao/issues";
import { natsStream, TOPICS } from "../nats";
import type { AlertMetric, AlertNotification } from "../protocol/alerting";
import type { TrackedIssue } from "../protocol/issues";
import {
  buildAlertNotification,
  buildIssueAlertNotification,
} from "../domain/alerting/notifications";

const COOLDOWN_MS = 3_600_000;

type Rule = Awaited<ReturnType<typeof alertRuleDAO.listEnabled>>[number];
type Channel = Awaited<
  ReturnType<typeof alertChannelDAO.listIdentities>
>[number];

function selectChannels(rule: Rule, channels: Channel[]): Channel[] {
  const ids = new Set(rule.channelIds);
  const selected =
    ids.size === 0 ? channels : channels.filter((c) => ids.has(c.id));
  if (selected.length === 0) {
    console.error(
      `[alerting] rule "${rule.name}" (${rule.id}) has no channels; skipped`,
    );
  }
  return selected;
}

// The message carries the channel identity only: the consumer resolves the
// config at delivery time, so secrets never sit in JetStream history or the
// DLQ stream. The message id dedupes republishes of the same firing.
async function publish(
  channels: Channel[],
  notification: AlertNotification,
  msgID: string,
): Promise<void> {
  for (const channel of channels) {
    await natsStream.publish(
      TOPICS.NOTIFY,
      JSON.stringify({ channel, notification }),
      { msgID: `${msgID}:${channel.id}` },
    );
  }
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

export async function evaluateThresholdRules(
  appId: string,
  projectId: string,
): Promise<void> {
  const [rules, channels] = await Promise.all([
    alertRuleDAO.listEnabled(appId, "threshold"),
    alertChannelDAO.listIdentities(projectId),
  ]);

  for (const rule of rules) {
    const { metric, operator, threshold, windowSeconds } = rule;
    if (
      metric === null ||
      operator === null ||
      threshold === null ||
      windowSeconds === null ||
      (rule.lastTriggeredAt &&
        Date.parse(rule.lastTriggeredAt) > Date.now() - COOLDOWN_MS)
    ) {
      continue;
    }
    try {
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
        continue;
      }
      const selected = selectChannels(rule, channels);
      const now = new Date().toISOString();
      if (
        selected.length === 0 ||
        !(await alertRuleDAO.claimFiring(
          rule.id,
          now,
          new Date(Date.now() - COOLDOWN_MS).toISOString(),
        ))
      ) {
        continue;
      }
      try {
        await publish(
          selected,
          buildAlertNotification(
            { ...rule, metric, operator, threshold, windowSeconds },
            value,
            appId,
            now,
          ),
          `${rule.id}:${now}`,
        );
      } catch (err) {
        // Release the claim so the next sweep retries the firing.
        await alertRuleDAO.recordTriggered(rule.id, rule.lastTriggeredAt);
        throw err;
      }
    } catch (err) {
      console.error(
        `[alerting] threshold rule "${rule.name}" (${rule.id}) failed:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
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
  const [rules, channels] = await Promise.all([
    alertRuleDAO.listEnabled(scope.appId, trigger, tx),
    alertChannelDAO.listIdentities(scope.projectId, tx),
  ]);
  const now = new Date().toISOString();

  for (const rule of rules) {
    const selected = selectChannels(rule, channels);
    if (selected.length === 0) continue;
    for (const issue of issues) {
      await publish(
        selected,
        buildIssueAlertNotification(
          rule.name,
          trigger,
          { fingerprint: issue.fingerprint, title: issue.title },
          scope.appId,
          now,
        ),
        `${rule.id}:${issue.id}:${scope.receivedAt}`,
      );
    }
    await alertRuleDAO.recordTriggered(rule.id, now, tx);
  }
}
