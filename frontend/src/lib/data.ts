export type Level = "fatal" | "error" | "warning" | "info";

import type { IssueStatus } from "shared/issues";

export type { IssueStatus };

export interface Frame {
  file: string;
  fn: string;
  line: number;
  col: number;
  inApp: boolean;
  context?: { line: number; code: string }[] | undefined;
}

export interface EventItem {
  id: string;
  issueId: string;
  title: string;
  level: Level;
  timestamp: string;
  release: string;
  environment: string;
  user: string;
  browser: string;
  os: string;
  hasReplay: boolean;
  replayId?: string | undefined;
  replayDuration?: number | undefined;
}

export interface Issue {
  id: string;
  shortId: string;
  type: string;
  message: string;
  culprit: string;
  level: Level;
  status: IssueStatus;
  events: number;
  users: number;
  firstSeen: string;
  lastSeen: string;
  firstSeenRelease: string;
  regressedIn?: string | undefined;
  frames: Frame[];
  tags: {
    environment: string;
    release: string;
    browser: string;
    os: string;
    device: string;
    flag: string;
    handled: string;
  };
  assignee?: string | undefined;
}

export type FlagType = "boolean" | "string" | "number" | "json";

export type FlagStatus = "draft" | "active" | "paused" | "archived";

export type FlagValue =
  boolean | string | number | null | FlagValue[] | { [key: string]: FlagValue };

export interface Variant {
  key: string;
  value: FlagValue;
  weight: number;
  exposures: number;
  conversions: number;
  conversion: number;
  errorRate: number;
  pValue?: number;
  isSignificant?: boolean;
  relativeImprovement?: number;
}

export interface Segment {
  id: string;
  name: string;
  description: string;
  rules: TargetingRule[];
  match?: "all" | "any";
  flagCount: number;
}

export interface Flag {
  key: string;
  description: string;
  type: FlagType;
  status: FlagStatus;
  defaultValue: FlagValue;
  variants: Variant[];
  groups: string[];
  primaryMetric: string;
  significance: number;
  pValue: number;
  updated: string;
}

export type ChannelType =
  "email" | "webhook" | "slack" | "rocketchat" | "pagerduty" | "opsgenie" | "msteams" | "victorops";

export type AlertMetric =
  "event_count" | "error_count" | "fatal_count" | "new_issue_count" | "latency";

/** An unresolved issue count: the server stops counting at 1000. */
export function issueCount(n: number) {
  return n >= 1000 ? "1,000+" : `${n}`;
}

export function compact(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${n}`;
}

export type TargetingOperator =
  | "is one of"
  | "is not one of"
  | "contains"
  | "does not contain"
  | "starts with"
  | "ends with"
  | "greater than"
  | "greater or equal"
  | "less than"
  | "less or equal";

export interface TargetingRule {
  id: string;
  attribute: string;
  operator: TargetingOperator;
  values: string[];
}

export const targetingAttributes = [
  "user.id",
  "user.email",
  "user.country",
  "user.plan",
  "context.os",
  "context.app_version",
  "context.browser",
  "context.device",
];

export function slugify(s: string) {
  return (
    s
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "item"
  );
}

export interface FlagVariantInput {
  key: string;
  value: FlagValue;
  weight: number;
}

export interface CreateFlagInput {
  key: string;
  description: string;
  type: FlagType;
  defaultValue: FlagValue;
  primaryMetric: string;
  variants: FlagVariantInput[];
  groups?: string[];
}

export function validateFlagVariants(type: FlagType, variants: FlagVariantInput[]): string[] {
  const errors: string[] = [];
  if (variants.some((v) => !v.key.trim())) errors.push("Every variant needs a key.");
  if (new Set(variants.map((v) => v.key.trim())).size !== variants.length)
    errors.push("Variant keys must be unique.");
  if (variants.some((v) => v.key.trim().toLowerCase() === "default"))
    errors.push('"default" is reserved for the default arm.');
  if (variants.some((v) => !Number.isFinite(v.weight) || v.weight < 0))
    errors.push("Weights must be finite, non-negative numbers.");
  if (variants.reduce((sum, v) => sum + v.weight, 0) > 100.0001)
    errors.push("Variant weights cannot exceed 100%.");
  if (
    variants.some((v) =>
      type === "boolean"
        ? typeof v.value !== "boolean"
        : type === "string"
          ? typeof v.value !== "string"
          : type === "number" && !(typeof v.value === "number" && Number.isFinite(v.value)),
    )
  )
    errors.push(`Every variant value must be valid ${type}.`);
  return errors;
}

// The share of sessions without a crash, floored to two decimals; "—" with no
// sessions.
export function crashFree(sessions: number, crashed: number): string {
  if (sessions === 0) return "—";
  // Integers first: 1 - 4/5 lands just under 0.2 in floating point.
  return `${Math.max(0, Math.floor(((sessions - crashed) * 10000) / sessions) / 100)}%`;
}
