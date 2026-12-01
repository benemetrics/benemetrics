import type { TargetingRule } from "./data";

export const targetingOperators: TargetingRule["operator"][] = [
  "is one of",
  "is not one of",
  "contains",
  "does not contain",
  "starts with",
  "ends with",
  "greater than",
  "greater or equal",
  "less than",
  "less or equal",
];

const ARRAY_OPERATORS: ReadonlySet<TargetingRule["operator"]> = new Set([
  "is one of",
  "is not one of",
]);

export function parseTargetValues(input: string): string[] {
  return [
    ...new Set(
      input
        .split(/[\n,]+/)
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

export function validateGroupCondition(
  condition: Pick<TargetingRule, "attribute" | "operator" | "values">,
): string | null {
  if (!condition.values.length) return "Enter at least one value.";
  if (!/^(user|context)\.[\w.]+$/.test(condition.attribute))
    return "Use a user.* or context.* attribute.";
  // The backend ANDs separate rules, so a multi-value scalar rule would
  // silently change meaning on save. Multi-value matching is "is one of".
  if (!ARRAY_OPERATORS.has(condition.operator) && condition.values.length > 1)
    return "This operator takes a single value; use “is one of” to match any of several values.";
  if (
    /greater|less/.test(condition.operator) &&
    condition.values.some((v) => !Number.isFinite(Number(v)))
  )
    return "Numeric comparisons require numbers.";
  return null;
}
