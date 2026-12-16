import type { Issue } from "@/lib/data";

export function linearNewIssueUrl(issue: Issue, issueUrl: string): string {
  const frame = issue.frames.find((entry) => entry.inApp) ?? issue.frames[0];
  const lines = [
    `Benemetrics issue: ${issueUrl}`,
    `- Issue: ${issue.shortId} (${issue.events} events, ${issue.users} users, last seen ${issue.lastSeen})`,
    issue.culprit && `- Culprit: ${issue.culprit}`,
    frame && `- Top frame: ${frame.file}:${frame.line} in ${frame.fn}`,
  ].filter((line): line is string => Boolean(line));
  const title = Array.from(`${issue.type}: ${issue.message}`).slice(0, 200);
  const build = () =>
    `https://linear.new?${new URLSearchParams({ title: title.join(""), description: lines.join("\n") })}`;
  while (build().length > 2000 && (lines.length > 1 || title.length > 0))
    if (lines.length > 1) lines.pop();
    else title.pop();
  return build();
}
