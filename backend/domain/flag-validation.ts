import { status } from "elysia";
import { segmentDAO } from "db/dao/feature-flags/segments";
import type { DbConn } from "db";

// The weight sum cannot be expressed in the schema. Weights may total less
// than 100: the remainder bucket serves the default (control) variant.
// Weights are 1-decimal shares (the UI sends "12.5", "1 in 250" → 0.4),
// so the total is rounded before comparing to dodge float dust.
export function assertVariants(
  variants: Array<{ key: string; weight: number; value?: unknown }>,
  type: string,
): void {
  if (
    new Set(variants.map((variant) => variant.key)).size !== variants.length
  ) {
    throw status(400, { error: "Variant keys must be unique" });
  }
  // "default" is the system fallback key (audience misses, remainder,
  // inactive flags). A user variant under that key would merge its
  // exposures into the system arm and corrupt measurement.
  if (
    variants.some((variant) => variant.key.trim().toLowerCase() === "default")
  ) {
    throw status(400, { error: '"default" is reserved for the default arm.' });
  }
  for (const variant of variants) {
    if (
      !Number.isFinite(variant.weight) ||
      variant.weight < 0 ||
      variant.weight > 100
    ) {
      throw status(400, {
        error: "Variant weights must be finite numbers between 0 and 100",
      });
    }
    if (Math.round(variant.weight * 10) / 10 !== variant.weight) {
      throw status(400, {
        error: "Variant weights allow at most 1 decimal place",
      });
    }
  }
  const total = variants.reduce((sum, variant) => sum + variant.weight, 0);
  if (Math.round(total * 10) / 10 > 100) {
    throw status(400, {
      error: `Variant weights must not exceed 100 (got ${total})`,
    });
  }
  for (const variant of variants) assertVariantValue(type, variant.value);
}

// Variant values arrive typed (unlike the string-encoded flag default), so
// JSON accepts anything serializable instead of requiring a JSON string.
export function assertVariantValue(type: string, value: unknown): void {
  switch (type) {
    case "boolean":
      if (typeof value !== "boolean") {
        throw status(400, {
          error: "A boolean flag requires boolean variant values",
        });
      }
      break;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw status(400, {
          error: "A number flag requires finite number variant values",
        });
      }
      break;
    case "string":
      if (typeof value !== "string") {
        throw status(400, {
          error: "A string flag requires string variant values",
        });
      }
      break;
    case "json": {
      // stringify yields undefined for undefined/functions and throws on
      // cycles or BigInt; both mean the value is not JSON.
      let serialized: string | undefined;
      try {
        serialized = JSON.stringify(value);
      } catch {}
      if (serialized === undefined) {
        throw status(400, {
          error: "A JSON flag requires JSON-serializable variant values",
        });
      }
      break;
    }
  }
}

// The flag value is validated like a variant value, except JSON: the
// default travels and stores as text, so it must be a JSON string while
// variant values arrive typed and accept anything serializable.
export function assertValue(type: string, value: unknown): void {
  if (type === "json") {
    if (typeof value !== "string") {
      throw status(400, {
        error: "A JSON flag requires a JSON string value",
      });
    }
    try {
      JSON.parse(value);
    } catch {
      throw status(400, { error: "A JSON flag requires valid JSON" });
    }
    return;
  }
  assertVariantValue(type, value);
}

export function assertTargetingRules(
  rules: Array<{ attribute: string; operator: string; value: unknown }>,
): void {
  for (const rule of rules) {
    const root = rule.attribute.split(".")[0];
    if (root !== "user" && root !== "context") {
      throw status(400, {
        error: `Targeting rule attribute must start with "user." or "context." (got "${rule.attribute}")`,
      });
    }
    const arrayOperator = rule.operator === "in" || rule.operator === "not_in";
    if (arrayOperator && !Array.isArray(rule.value)) {
      throw status(400, {
        error: `Operator ${rule.operator} requires an array value`,
      });
    }
    if (!arrayOperator && Array.isArray(rule.value)) {
      throw status(400, {
        error: `Operator ${rule.operator} requires a scalar value`,
      });
    }
  }
}

// A flag with no groups serves nobody. Omitting the list means no
// audience; attach a group (including the project's everyone group)
// to serve anyone. IDs are UUIDs (schema-checked) and must belong to the
// same project.
export async function resolveSegments(
  projectId: string,
  ids: string[] | undefined,
  conn?: DbConn,
): Promise<string[]> {
  if (!ids || ids.length === 0) return [];
  const unique = [...new Set(ids)];
  const found = new Set(await segmentDAO.idsInProject(unique, projectId, conn));
  const foreign = unique.find((id) => !found.has(id));
  if (foreign) {
    throw status(400, {
      error: `Segment ${foreign} does not belong to this project`,
    });
  }
  return unique;
}
