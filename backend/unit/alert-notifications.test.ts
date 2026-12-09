/**
 * Pure alerting notification builders.
 */
import { describe, it, expect } from "bun:test";
import {
  buildAlertNotification,
  buildChannelTestNotification,
  buildIssueAlertNotification,
  metricLabel,
} from "../domain/alerting/notifications";

describe("alerting notifications", () => {
  it("builds threshold, issue and test notifications", () => {
    const threshold = buildAlertNotification(
      {
        name: "Errors",
        metric: "error_count",
        operator: "gt",
        threshold: 5,
        windowSeconds: 60,
        percentile: null,
      },
      10,
      "app-1",
      "2026-01-01T00:00:00.000Z",
    );
    expect(threshold).toMatchObject({
      title: "Alert: Errors",
      severity: "warning",
      trigger: "threshold",
      value: 10,
    });

    const latency = buildAlertNotification(
      {
        name: "Latency",
        metric: "latency",
        percentile: 95,
        operator: "gt",
        threshold: 400,
        windowSeconds: 60,
      },
      480,
      "app-1",
      "2026-01-01T00:00:00.000Z",
    );
    expect(latency.message).toContain("latency p95 is 480");
    expect(latency.percentile).toBe(95);
    expect(metricLabel({ metric: "latency", percentile: 99 })).toBe(
      "latency p99",
    );
    expect(metricLabel({ metric: "error_count" })).toBe("error_count");

    const issue = buildIssueAlertNotification(
      "New issue",
      "new_issue",
      { fingerprint: "fp", title: "Boom" },
      "app-1",
      "2026-01-01T00:00:00.000Z",
    );
    expect(issue.message).toContain("New issue in app app-1");
    expect(issue.issue).toEqual({ fingerprint: "fp", title: "Boom" });

    const test = buildChannelTestNotification("Webhook");
    expect(test.title).toContain("Webhook");
    expect(test.severity).toBe("info");
  });
});
