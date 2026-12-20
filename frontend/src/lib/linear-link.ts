import type { Issue } from "@/lib/data";
import type { TagBreakdown } from "@/lib/tracker-breakdowns";

const cell = (value: string) =>
  Array.from(value.replace(/\s+/g, " ").trim()).slice(0, 120).join("").replaceAll("|", "\\|");

const row = (cells: string[]) => `| ${cells.join(" | ")} |`;

export function linearNewIssueUrl(
  issue: Issue,
  issueUrl: string,
  breakdowns: TagBreakdown[] = [],
  teamKey?: string,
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
    issue.culprit && ["Culprit", `\`${cell(issue.culprit).replaceAll("`", "'")}\``],
  ].filter((fact): fact is string[] => Array.isArray(fact));
  const blocks = [
    `[Open in Benemetrics](${issueUrl})`,
    ["| | |", "|---|---|", ...facts.map(row)].join("\n"),
    ...breakdowns
      .filter((breakdown) => breakdown.rows.length > 0)
      .map((breakdown) =>
        [
          `**${cell(breakdown.title)}**`,
          "",
          row([cell(breakdown.column), "Events", "Users"]),
          "|---|---|---|",
          ...breakdown.rows.map((entry) => row([cell(entry.value), String(entry.events), String(entry.users)])),
        ].join("\n"),
      ),
  ];
  const title = Array.from(`${issue.type}: ${issue.message}`).slice(0, 200);
  const build = () =>
    `${teamKey ? `https://linear.app/team/${encodeURIComponent(teamKey)}/new` : "https://linear.new"}?${new URLSearchParams({ title: title.join(""), description: blocks.join("\n\n") })}`;
  while (build().length > 2000 && blocks.length > 1) blocks.pop();
  while (build().length > 2000 && title.length > 0) title.pop();
  return build();
}
