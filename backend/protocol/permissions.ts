import { type as arktype } from "arktype";
import { status } from "elysia";

const MAX_SCOPE_ENTRIES = 100;
const MAX_SCOPE_ENTRY_LENGTH = 128;

export const permissionRuleBodySchema = arktype({
  name: "string >= 1",
  group: "string >= 1?",
  projectIds: "string[]?",
  isEnabled: "boolean?",
  canWrite: "boolean?",
});

export const permissionGrantBodySchema = arktype({
  identityId: "string >= 1",
  label: "string?",
  projectIds: "string[]?",
  isEnabled: "boolean?",
  canWrite: "boolean?",
});

export const permissionRulePatchSchema = arktype({
  name: "string >= 1?",
  group: "string >= 1?",
  projectIds: "string[]?",
  isEnabled: "boolean?",
  canWrite: "boolean?",
});

export const permissionGrantPatchSchema = arktype({
  identityId: "string >= 1?",
  label: "string?",
  projectIds: "string[]?",
  isEnabled: "boolean?",
  canWrite: "boolean?",
});

export function normalizeScopeList(values: string[], field: string): string[] {
  if (values.length > MAX_SCOPE_ENTRIES) {
    throw status(400, {
      error: `"${field}" accepts at most ${MAX_SCOPE_ENTRIES} entries`,
    });
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.length > MAX_SCOPE_ENTRY_LENGTH) {
      throw status(400, {
        error: `"${field}" entries are at most ${MAX_SCOPE_ENTRY_LENGTH} characters`,
      });
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(trimmed);
  }
  return normalized;
}
