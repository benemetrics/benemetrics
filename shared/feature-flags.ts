import { type as arktype } from "arktype";

export const flagStatusSchema = arktype(
  "'draft' | 'active' | 'paused' | 'archived'",
);

export const flagTypeSchema = arktype(
  "'boolean' | 'string' | 'number' | 'json'",
);

export const targetingRuleSchema = arktype({
  attribute: "string >= 1",
  operator:
    "'equals' | 'not_equals' | 'contains' | 'not_contains' | 'starts_with' | 'ends_with' | 'in' | 'not_in' | 'greater_than' | 'less_than' | 'greater_than_or_equal' | 'less_than_or_equal'",
  value: "unknown",
});

export const flagVariantSchema = arktype({
  key: "string >= 1",
  name: "string >= 1",
  value: "unknown",
  weight: "number",
});

type FeatureFlagStatus = typeof flagStatusSchema.infer;
type FeatureFlagType = typeof flagTypeSchema.infer;
type FeatureFlagVariant = typeof flagVariantSchema.infer;
type TargetingRule = typeof targetingRuleSchema.infer;

interface OfrepEvaluationSuccess {
  key: string;
  value: unknown;
  reason: "DEFAULT" | "SPLIT" | "DISABLED";
  variant?: string;
  metadata?: Record<string, boolean | string | number>;
}

interface FlagResults {
  featureFlagId: string;
  primaryMetric: string;
  variants: Array<{
    key: string;
    name: string;
    participants: number;
    conversions: number;
    conversionRate: number;
    confidenceInterval: [number, number];
    pValue?: number;
    isSignificant?: boolean;
    relativeImprovement?: number;
  }>;
  recommendation: {
    winner?: string;
    confidence: "high" | "medium" | "low";
    action: "implement" | "continue";
  };
}

export type {
  FeatureFlagStatus,
  FeatureFlagType,
  FeatureFlagVariant,
  TargetingRule,
  OfrepEvaluationSuccess,
  FlagResults,
};
