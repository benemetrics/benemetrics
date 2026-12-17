import type { Issue } from "@/lib/data";
import type { TagBreakdown } from "@/lib/tracker-breakdowns";

const cell = (value: string) =>
  Array.from(value.replace(/\s+/g, " ").trim())
    .slice(0, 120)
    .join("")
    .replace(/[\\|[\]{}*_~^+?!]/g, "\\$&");

const row = (cells: string[]) => `|${cells.map((cell) => cell || " ").join("|")}|`;

export function jiraNewIssueUrl(
  issue: Issue,
  issueUrl: string,
  jira: { siteUrl: string; projectId: string; issueTypeId?: string | null },
  breakdowns: TagBreakdown[] = [],
): string {
  const facts = [
    ["Events", String(issue.events)],
    issue.users > 0 && ["Users affected", String(issue.users)],
    [
      "First seen",
      issue.firstSeen.slice(0, 10) +
        (issue.firstSeenRelease ? ` · release ${cell(issue.firstSeenRelease)}` : ""),
    ],
    [
      "Last seen",
      issue.lastSeen.slice(0, 10) + (issue.tags.release ? ` · release ${cell(issue.tags.release)}` : ""),
    ],
    issue.tags.environment && ["Environment", cell(issue.tags.environment)],
    issue.culprit && ["Culprit", `{{${cell(issue.culprit)}}}`],
  ].filter((fact): fact is string[] => Array.isArray(fact));
  const blocks = [
    `[Open in Benemetrics (${issue.id})|${issueUrl}]`,
    facts.map(([label, value]) => row([`*${label}*`, value!])).join("\n"),
    ...breakdowns
      .filter((breakdown) => breakdown.rows.length > 0)
      .map((breakdown) =>
        [
          `*${cell(breakdown.title)}*`,
          `||${[cell(breakdown.column), "Events", "Users"].join("||")}||`,
          ...breakdown.rows.map((entry) => row([cell(entry.value), String(entry.events), String(entry.users)])),
        ].join("\n"),
      ),
  ];
  const summary = Array.from(`${issue.type}: ${issue.message}`).slice(0, 200);
  const build = () =>
    `${jira.siteUrl}/secure/CreateIssueDetails!init.jspa?${new URLSearchParams({
      pid: jira.projectId,
      ...(jira.issueTypeId && { issuetype: jira.issueTypeId }),
      summary: summary.join(""),
      description: blocks.join("\n\n"),
    })}`;
  while (build().length > 2000 && blocks.length > 1) blocks.pop();
  while (build().length > 2000 && summary.length > 0) summary.pop();
  return build();
}
