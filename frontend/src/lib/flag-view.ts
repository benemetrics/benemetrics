import type {
  FeatureFlagStatus,
  FeatureFlagVariant,
  FlagResults,
  TargetingRule as BackendTargetingRule,
} from "shared/feature-flags";
import type { Flag, FlagType, FlagValue, Segment, TargetingRule, Variant } from "@/lib/data";

type BackendOperator = BackendTargetingRule["operator"];

export interface BackendFlag {
  id: string;
  key: string;
  description: string;
  type: FlagType;
  value: string;
  variants: FeatureFlagVariant[];
  segments: string[];
  status: FeatureFlagStatus;
  primaryMetric: string;
  projectId: string;
  updatedAt: string;
  // Set on list rows only: the (updatedAt, id) position to page after.
  cursor?: string;
}

export interface BackendSegment {
  id: string;
  projectId: string;
  name: string;
  description: string;
  match?: "all" | "any";
  rules: BackendTargetingRule[];
  flagCount?: number;
}

export interface FlagView extends Flag {
  flagId: string;
  winner?: string;
}

const TO_UI: Record<BackendOperator, TargetingRule["operator"]> = {
  equals: "is one of",
  not_equals: "is not one of",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  in: "is one of",
  not_in: "is not one of",
  greater_than: "greater than",
  less_than: "less than",
  greater_than_or_equal: "greater or equal",
  less_than_or_equal: "less or equal",
};

const TO_BACKEND: Record<TargetingRule["operator"], BackendOperator> = {
  "is one of": "in",
  "is not one of": "not_in",
  contains: "contains",
  "does not contain": "not_contains",
  "starts with": "starts_with",
  "ends with": "ends_with",
  "greater than": "greater_than",
  "greater or equal": "greater_than_or_equal",
  "less than": "less_than",
  "less or equal": "less_than_or_equal",
};

const ARRAY_OPERATORS: ReadonlySet<BackendOperator> = new Set(["in", "not_in"]);

export function toBackendRules(rules: TargetingRule[]): BackendTargetingRule[] {
  const result: BackendTargetingRule[] = [];
  for (const rule of rules) {
    const values = rule.values.filter((value) => value.length > 0);
    if (values.length === 0) continue;
    // A single value under "is one of" stays a scalar rule so single-value
    // rules round-trip exactly. Only genuine multi-value input becomes an
    // array — this also preserves hand-crafted ANDed equals rules on save
    // instead of collapsing them into one OR.
    if (rule.operator === "is one of" && values.length === 1) {
      result.push({
        attribute: rule.attribute,
        operator: "equals",
        value: values[0],
      });
      continue;
    }
    if (rule.operator === "is not one of" && values.length === 1) {
      result.push({
        attribute: rule.attribute,
        operator: "not_equals",
        value: values[0],
      });
      continue;
    }
    const operator = TO_BACKEND[rule.operator];
    if (ARRAY_OPERATORS.has(operator)) {
      result.push({
        attribute: rule.attribute,
        operator,
        value: values,
      });
      continue;
    }
    const [first] = values;
    result.push({
      attribute: rule.attribute,
      operator,
      value: operator.startsWith("greater") || operator.startsWith("less") ? Number(first) : first,
    });
  }
  return result;
}

export function toBackendVariants(
  variants: Array<{ key: string; value: FlagValue; weight: number }>,
) {
  return variants.map(({ key, value, weight }) => ({ key, name: key, value, weight }));
}

export function parseFlagValue(type: FlagType, raw: unknown): FlagValue {
  switch (type) {
    case "boolean":
      return raw === true || raw === "true";
    case "number": {
      const value = typeof raw === "number" ? raw : Number(raw);
      return Number.isFinite(value) ? value : 0;
    }
    case "string":
      return typeof raw === "string" ? raw : String(raw ?? "");
    case "json": {
      if (typeof raw === "string") {
        try {
          return JSON.parse(raw) as FlagValue;
        } catch {
          return raw;
        }
      }
      return (raw ?? {}) as FlagValue;
    }
  }
}

export function encodeDefaultValue(type: FlagType, value: FlagValue): string | number | boolean {
  switch (type) {
    case "json":
      return JSON.stringify(value);
    case "number":
      return typeof value === "number" ? value : Number(value);
    case "boolean":
      return Boolean(value);
    case "string":
      return typeof value === "string" ? value : JSON.stringify(value);
  }
}

export function toFlagView(flag: BackendFlag, results?: FlagResults): FlagView {
  const stats = new Map((results?.variants ?? []).map((variant) => [variant.key, variant]));
  const sourceVariants: FeatureFlagVariant[] =
    flag.variants.length > 0
      ? flag.variants
      : [{ key: "default", name: "Default", value: flag.value, weight: 100 }];
  const variants: Variant[] = sourceVariants.map((variant) => {
    const stat = stats.get(variant.key);
    return {
      key: variant.key,
      value: parseFlagValue(flag.type, variant.value),
      weight: variant.weight,
      exposures: stat?.participants ?? 0,
      conversions: stat?.conversions ?? 0,
      conversion: stat?.conversionRate ?? 0,
      // No backend parity: results carry no error signal; mock as 0.
      errorRate: 0,
      ...(stat?.pValue !== undefined ? { pValue: stat.pValue } : {}),
      ...(stat?.isSignificant !== undefined ? { isSignificant: stat.isSignificant } : {}),
      ...(stat?.relativeImprovement !== undefined
        ? { relativeImprovement: stat.relativeImprovement }
        : {}),
    };
  });
  const winner = results?.recommendation.winner;
  const best = results?.variants.find((variant) => variant.key === winner) ?? results?.variants[0];
  const pValue = best?.pValue ?? 1;
  return {
    flagId: flag.id,
    key: flag.key,
    description: flag.description ?? "",
    type: flag.type,
    status: flag.status,
    defaultValue: parseFlagValue(flag.type, flag.value),
    variants,
    groups: [...flag.segments],
    primaryMetric: flag.primaryMetric,
    significance: best?.isSignificant ? 0.95 : Math.max(0, 1 - pValue),
    pValue,
    updated: flag.updatedAt,
    ...(winner ? { winner } : {}),
  };
}

export function toSegmentView(segment: BackendSegment): Segment {
  return {
    id: segment.id,
    name: segment.name,
    description: segment.description ?? "",
    rules: segment.rules.map((rule, index) => ({
      id: `${segment.id}:${index}`,
      attribute: rule.attribute,
      operator: TO_UI[rule.operator],
      values: Array.isArray(rule.value)
        ? rule.value.map((entry) => String(entry))
        : rule.value === null || rule.value === undefined
          ? []
          : [String(rule.value)],
    })),
    match: segment.match === "any" ? "any" : "all",
    flagCount: segment.flagCount ?? 0,
  };
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export function remainder(weights: number[]): number {
  return Math.max(0, r1(100 - weights.reduce((s, w) => s + w, 0)));
}

export function parseWeight(raw: string): number | null {
  const ratio = /^\s*1\s*in\s*(\d+(?:\.\d+)?)\s*$/i.exec(raw);
  if (ratio) {
    const n = Number(ratio[1]);
    return n >= 1 ? r1(100 / n) : null;
  }
  const n = Number(raw.replace("%", "").trim());
  return raw.trim() && Number.isFinite(n) ? r1(n) : null;
}

export function splitSentence(variants: { key: string; weight: number }[]): string {
  const parts = variants.filter((v) => v.weight > 0).map((v) => `${v.weight}% get ${v.key}`);
  const rest = remainder(variants.map((v) => v.weight));
  const tail = rest > 0 ? `${rest}% stay on default` : "nobody stays on default";
  return parts.length ? `${parts.join(", ")}, ${tail}` : "everyone stays on default";
}

export function audienceSentence(groups: { name: string; rules: { length: number } }[]): string {
  if (!groups.length) return "Nobody is in the audience";
  if (groups.some((g) => g.rules.length === 0)) return "Everyone is in the audience";
  return `Users matching any of these ${groups.length === 1 ? "group" : "groups"}`;
}

export function moveBoundary(weights: number[], k: number, pos: number): number[] {
  const arms = [remainder(weights), ...weights];
  const edges = arms.reduce<number[]>((acc, w) => [...acc, r1((acc.at(-1) ?? 0) + w)], []);
  const lo = k === 0 ? 0 : (edges[k - 1] ?? 0);
  const hi = edges[k + 1] ?? 100;
  edges[k] = r1(Math.max(lo, Math.min(hi, Math.round(pos))));
  return edges.map((e, i) => r1(e - (i ? (edges[i - 1] ?? 0) : 0))).slice(1);
}
