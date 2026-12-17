import type { FlagExposureEvent } from "clickhouse/schema/flag-exposures";
import type { OfrepEvaluationSuccess } from "shared/feature-flags";
import {
  featureFlagDAO,
  type ServingFlag,
  type ServingSegment,
} from "db/dao/feature-flags";
import { cached, forget, keys } from "../cache";
import { metrics, nats, TOPICS } from "../nats";
import { assertFound } from "./route-schemas";
import { observability } from "../observability";

type EvaluationResult = {
  variantKey: string;
  value: unknown;
  reason: OfrepEvaluationSuccess["reason"];
};

/**
 * Rules are authored as text (the UI is string-based) but evaluated against
 * typed SDK context, so equality has to bridge the two. "true"/"false" coerce
 * to booleans and strict JSON numbers to numbers: "42" matches 42, "true"
 * matches true. Anything else stays a string — including zero-padded,
 * hex-looking or Infinity strings, which never coerce.
 */
function coerceRuleValue(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const text = raw.trim();
  if (text === "") return raw;
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(text)) return Number(text);
  return raw;
}

function matches(
  operator: string,
  userValue: unknown,
  ruleValue: unknown,
): boolean {
  if (userValue === undefined) return false;
  switch (operator) {
    case "equals":
      return coerceRuleValue(userValue) === coerceRuleValue(ruleValue);
    case "not_equals":
      return coerceRuleValue(userValue) !== coerceRuleValue(ruleValue);
    case "contains":
      return String(userValue).includes(String(ruleValue));
    case "not_contains":
      return !String(userValue).includes(String(ruleValue));
    case "starts_with":
      return String(userValue).startsWith(String(ruleValue));
    case "ends_with":
      return String(userValue).endsWith(String(ruleValue));
    case "in":
      return (
        Array.isArray(ruleValue) &&
        ruleValue.some(
          (entry) => coerceRuleValue(entry) === coerceRuleValue(userValue),
        )
      );
    case "not_in":
      return (
        Array.isArray(ruleValue) &&
        !ruleValue.some(
          (entry) => coerceRuleValue(entry) === coerceRuleValue(userValue),
        )
      );
    case "greater_than":
      return Number(userValue) > Number(ruleValue);
    case "less_than":
      return Number(userValue) < Number(ruleValue);
    case "greater_than_or_equal":
      return Number(userValue) >= Number(ruleValue);
    case "less_than_or_equal":
      return Number(userValue) <= Number(ruleValue);
    default:
      return false;
  }
}

function bucketFor(flagKey: string, targetingKey: string): number {
  let hash = 0x811c9dc5;
  const input = `${flagKey}:${targetingKey}`;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  // Permille buckets: 1-decimal weights ("1 in 250" → 0.4) only resolve
  // truthfully below 1% on a 0–999 range. Re-bucketing reshuffles users
  // across arms once, but the per-arm shares stay the same.
  return (hash >>> 0) % 1000;
}

// Misses, the unweighted remainder and inactive flags are all served the
// flag default under the system "default" key. Keys are opaque user input,
// so the default is identified by the flag — never by matching a variant key.
export function defaultResult(
  flag: ServingFlag,
  reason: EvaluationResult["reason"],
): EvaluationResult {
  // The stored default is text, so it is decoded back to the flag type
  // (mirrors the UI decoder); an undecodable number falls back to 0 and
  // undecodable JSON to the raw text.
  let value: unknown = flag.value;
  if (flag.type === "boolean") value = flag.value === "true";
  else if (flag.type === "number")
    value = Number.isFinite(Number(flag.value)) ? Number(flag.value) : 0;
  else if (flag.type === "json")
    try {
      value = JSON.parse(flag.value);
    } catch {}
  return { variantKey: "default", value, reason };
}

export function isSegmentMatch(
  rules: Array<{ attribute: string; operator: string; value: unknown }>,
  targetingKey: string,
  context?: Record<string, unknown>,
  match: "all" | "any" = "all",
): boolean {
  // Empty rules are the all-users segment: they match everyone in either mode.
  if (rules.length === 0) return true;
  const hit = (rule: {
    attribute: string;
    operator: string;
    value: unknown;
  }) => {
    // `user.` and `context.` prefixes are optional; `id` is the targeting key.
    const key =
      rule.attribute.startsWith("user.") ||
      rule.attribute.startsWith("context.")
        ? rule.attribute.split(".").slice(1).join(".")
        : rule.attribute;
    return matches(
      rule.operator,
      key === "id" ? targetingKey : context?.[key],
      rule.value,
    );
  };
  return match === "any" ? rules.some(hit) : rules.every(hit);
}

export function matchedSegmentIds(
  segments: ServingSegment[],
  targetingKey: string,
  context?: Record<string, unknown>,
): Set<string> {
  return new Set(
    segments
      .filter((segment) =>
        isSegmentMatch(
          segment.rules,
          targetingKey,
          context,
          segment.match === "any" ? "any" : "all",
        ),
      )
      .map((segment) => segment.id),
  );
}

/** Stateless serving: a pure function of config + targeting key. The same
 * input always buckets the same way; stability across config changes is the
 * client's job (e.g. fetch once at startup). Audience lives in groups only:
 * a flag with no matched group serves the default. */
export function evaluateFlag(
  flag: ServingFlag,
  targetingKey: string,
  matched: Set<string>,
): EvaluationResult {
  if (!flag.segments.some((id) => matched.has(id)))
    return defaultResult(flag, "DEFAULT");
  // Integer permille walk: weights carry at most 1 decimal (enforced in
  // assertVariants), so Math.round(weight * 10) is exact and float dust
  // can never steal or drop a boundary bucket.
  const bucket = bucketFor(flag.key, targetingKey);
  let cumulative = 0;
  for (const variant of flag.variants) {
    cumulative += Math.round(variant.weight * 10);
    if (bucket < cumulative)
      return { variantKey: variant.key, value: variant.value, reason: "SPLIT" };
  }
  return defaultResult(flag, "SPLIT");
}

/** Evaluates flags in the OFREP wire shape. Exposures are logged for
 * measurement only, in one batch onto NATS (never awaited on ClickHouse):
 * every active serving is recorded — SPLIT
 * results under their variant key, misses under the system "default" key —
 * so stats has a denominator for every arm. Inactive flags never touch the
 * table, and previews (dry-run) never reach this path. */
export function evaluateMany(
  rows: ServingFlag[],
  targetingKey: string,
  matched: Set<string>,
): OfrepEvaluationSuccess[] {
  const exposures: FlagExposureEvent[] = [];
  const entries: OfrepEvaluationSuccess[] = [];
  for (const flag of rows) {
    const active = flag.status === "active";
    const result = active
      ? evaluateFlag(flag, targetingKey, matched)
      : defaultResult(flag, "DISABLED");
    if (active)
      exposures.push({
        projectId: flag.projectId,
        flagId: flag.id,
        measurementVersion: flag.measurementVersion,
        variantKey: result.variantKey,
        userId: targetingKey,
      });
    entries.push({
      key: flag.key,
      value: result.value,
      reason: result.reason,
      variant: result.variantKey,
      metadata: { flagType: flag.type },
    });
  }
  if (exposures.length > 0)
    void Promise.resolve(metrics.push(TOPICS.FLAG_EXPOSURES, exposures)).catch((error) => {
      console.error("[flags] exposure publish failed:", error);
      observability.report(error);
    });
  return entries;
}

/** A project's serving config from the cache; a miss loads it in one query. */
export async function flagConfig(projectId: string) {
  const { config } = await cached(keys.flags(projectId), {
    config: () => featureFlagDAO.servingConfig(projectId),
  });
  // Only a project deleted under a still-cached app has no config.
  return assertFound(config);
}

/**
 * Call after a commit that changes what a project serves. The writer fills
 * the new cache version before telling the project's SSE clients, so their
 * refetches all hit the cache instead of loading it at once. The message
 * carries the new ETag, so a stream forwards it without reading anything.
 */
export async function publishFlagChange(projectId: string): Promise<void> {
  await forget(keys.flags(projectId));
  const { etag } = await flagConfig(projectId);
  nats.publish(`${TOPICS.FLAGS_CHANGED}.${projectId}`, etag);
}
