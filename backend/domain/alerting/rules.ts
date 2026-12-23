import { status } from "elysia";

export const ruleFields = {
  trigger: "'threshold' | 'new_issue' | 'regression'?",
  metric:
    "'event_count' | 'error_count' | 'fatal_count' | 'new_issue_count' | 'latency'?",
  operator: "'gt' | 'lt'?",
  threshold: "number?",
  // Bounded like the UI's largest window: every sweep queries the window.
  windowSeconds: "0 < number.integer <= 86400?",
  measurement: "string?",
  percentile: "0 <= number <= 100?",
  // A rule targets a few channels; the cap bounds its named list.
  channelIds: "string.uuid[] <= 100?",
} as const;

interface RuleShape {
  trigger: string;
  metric: string | null;
  operator: string | null;
  threshold: number | null;
  windowSeconds: number | null;
  measurement: string | null;
  percentile: number | null;
}

export const NO_THRESHOLD = {
  metric: null,
  operator: null,
  threshold: null,
  windowSeconds: null,
  measurement: null,
  percentile: null,
};

export function normalizeRule(
  current: RuleShape,
  body: Partial<RuleShape>,
): RuleShape {
  const rule = { ...current, ...body };
  if (rule.trigger !== "threshold") {
    if (Object.keys(NO_THRESHOLD).some((key) => key in body))
      throw status(400, {
        error:
          "issue triggers do not accept metric, operator, threshold, windowSeconds, measurement or percentile",
      });
    return { trigger: rule.trigger, ...NO_THRESHOLD };
  }
  const {
    trigger, metric, operator, threshold,
    windowSeconds,
  } = rule;
  if (
    metric === null ||
    operator === null ||
    threshold === null ||
    windowSeconds === null
  )
    throw status(400, {
      error:
        "threshold rules require metric, operator, windowSeconds and a static threshold",
    });
  const base = { trigger, metric, operator, threshold, windowSeconds };
  if (metric !== "latency") {
    if ("measurement" in body || "percentile" in body)
      throw status(400, {
        error: "measurement and percentile are only valid for latency rules",
      });
    return { ...base, measurement: null, percentile: null };
  }
  const measurement = rule.measurement?.trim();
  if (!measurement || rule.percentile === null)
    throw status(400, {
      error: "latency rules require a measurement and a percentile",
    });
  return { ...base, measurement, percentile: rule.percentile };
}
