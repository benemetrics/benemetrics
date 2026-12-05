import type { Issue } from "@/lib/data";

export const issueFilterKeys = [
  "level",
  "is",
  "release",
  "environment",
  "browser",
  "os",
  "device",
  "flag",
  "handled",
  "assignee",
] as const;
export type IssueFilterKey = (typeof issueFilterKeys)[number];

export const issueFilterHints: Record<IssueFilterKey, string> = {
  level: "Severity",
  is: "Triage status",
  release: "Release version",
  environment: "Deploy environment",
  browser: "Browser / runtime",
  os: "OS & version (e.g. Android 15)",
  device: "Device type or model",
  flag: "Feature flag state (key=variant)",
  handled: "Caught by your code",
  assignee: "Who owns it",
};

export function issueFilterValues(key: IssueFilterKey, issues: Issue[]): string[] {
  if (key === "is") return ["unresolved", "resolved", "ignored"];
  if (key === "level") return ["fatal", "error", "warning", "info"];
  if (key === "handled") return ["yes", "no"];
  return [
    ...new Set(
      issues.map((i) => (key === "assignee" ? (i.assignee ?? "unassigned") : i.tags[key]) ?? ""),
    ),
  ]
    .filter(Boolean)
    .sort();
}

export function formatToken(key: string, value: string) {
  return `${key}:${value.includes(" ") ? `"${value}"` : value}`;
}

export type Suggestion = { label: string; hint?: string; insert: string };

export function issueFilterSuggestions(query: string, issues: Issue[]): Suggestion[] {
  const m = query.match(/^(.*?)((?:[^\s"]|"[^"]*"?)*)$/);
  const head = m?.[1] ?? "";
  const cur = m?.[2] ?? "";
  const split = cur.indexOf(":");
  if (split < 0) {
    const pre = cur.toLowerCase();
    return issueFilterKeys
      .filter((k) => k.startsWith(pre))
      .map((k) => ({ label: `${k}:`, hint: issueFilterHints[k], insert: `${head}${k}:` }));
  }
  const key = cur.slice(0, split) as IssueFilterKey;
  if (!issueFilterKeys.includes(key)) return [];
  const pre = cur
    .slice(split + 1)
    .replaceAll('"', "")
    .toLowerCase();
  return issueFilterValues(key, issues)
    .filter((v) => v.toLowerCase().includes(pre))
    .map((v) => ({ label: formatToken(key, v), insert: `${head}${formatToken(key, v)} ` }));
}
