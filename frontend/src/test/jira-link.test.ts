import { describe, expect, it } from "bun:test";
import type { Issue } from "../lib/data";
import { jiraNewIssueUrl } from "../lib/jira-link";
import type { TagBreakdown } from "../lib/tracker-breakdowns";

const id = "2f1c7d1e-0000-7000-8000-000000000001";
const issueUrl = `https://bene.example/projects/p/apps/a/issues/${id}`;
const jira = { siteUrl: "https://acme.atlassian.net", projectId: "10000", issueTypeId: "10004" };

const issue: Issue = {
  id,
  shortId: "ABCDEF01",
  type: "TypeError",
  message: "Cannot read properties of undefined",
  culprit: "CartSummary.computeTotal",
  level: "error",
  status: "unresolved",
  events: 42,
  users: 17,
  firstSeen: "2026-11-01T10:00:00.000Z",
  lastSeen: "2026-11-12T09:00:00.000Z",
  firstSeenRelease: "1.0.0",
  frames: [],
  tags: { environment: "production", release: "1.2.0", browser: "", os: "", device: "", flag: "", handled: "" },
};

const browsers: TagBreakdown = {
  title: "Top browsers",
  column: "Browser",
  rows: [
    { value: "Chrome 131", events: 812, users: 201 },
    { value: "Safari 17", events: 244, users: 90 },
  ],
};

const parsed = (
  view: Issue,
  breakdowns: TagBreakdown[] = [],
  site: { siteUrl: string; projectId: string; issueTypeId?: string } = jira,
) =>
  new URL(jiraNewIssueUrl(view, issueUrl, site, breakdowns));
const descriptionOf = (view: Issue, breakdowns: TagBreakdown[] = []) =>
  parsed(view, breakdowns).searchParams.get("description") ?? "";

describe("Jira create link", () => {
  it("opens the create form of the linked project with a summary and description", () => {
    const url = parsed(issue);

    expect(url.origin + url.pathname).toBe("https://acme.atlassian.net/secure/CreateIssueDetails!init.jspa");
    expect([...url.searchParams.keys()].sort()).toEqual(["description", "issuetype", "pid", "summary"]);
    expect(url.searchParams.get("pid")).toBe("10000");
    expect(url.searchParams.get("issuetype")).toBe("10004");
    expect(url.searchParams.get("summary")).toBe("TypeError: Cannot read properties of undefined");
  });

  it("sends no issue type when the project has none to offer", () => {
    const url = parsed(issue, [], { siteUrl: jira.siteUrl, projectId: "10000" });

    expect([...url.searchParams.keys()].sort()).toEqual(["description", "pid", "summary"]);
  });

  it("writes the issue id as visible text, because Jira's search does not index link addresses", () => {
    const visible = descriptionOf(issue).replace(/\[[^|\]]*\|[^\]]*\]/g, (link) => link.slice(1, link.indexOf("|")));

    expect(visible).toContain(id);
  });

  it("caps the summary at 200 characters", () => {
    const summary = parsed({ ...issue, message: "x".repeat(500) }).searchParams.get("summary")!;

    expect(Array.from(summary)).toHaveLength(200);
  });

  it("never cuts an emoji in the summary", () => {
    const summary = parsed({ ...issue, message: "😀".repeat(500) }).searchParams.get("summary")!;

    expect(Array.from(summary).length).toBeLessThanOrEqual(200);
    expect(summary).not.toContain(String.fromCharCode(0xfffd));
    expect(summary).toMatch(/^TypeError: (😀)+$/u);
  });

  it("starts the description with the link back, then the facts in wiki markup, and has no stack trace", () => {
    const lines = descriptionOf({ ...issue, frames: [{ filename: "a.ts", function: "boom", lineno: 1, colno: 1, in_app: true }] as never }).split("\n");

    expect(lines[0]).toBe(`[Open in Benemetrics (${id})|${issueUrl}]`);
    const text = lines.join("\n");
    expect(text).toContain("|*Events*|42|");
    expect(text).toContain("|*Users affected*|17|");
    expect(text).toContain("|*First seen*|2026-11-01 · release 1.0.0|");
    expect(text).toContain("|*Last seen*|2026-11-12 · release 1.2.0|");
    expect(text).toContain("|*Environment*|production|");
    expect(text).toContain("|*Culprit*|{{CartSummary.computeTotal}}|");
    expect(text).not.toContain("boom");
  });

  it("leaves out what the issue does not have", () => {
    const text = descriptionOf({ ...issue, users: 0, culprit: "", firstSeenRelease: "", tags: { ...issue.tags, environment: "", release: "" } });

    expect(text).not.toContain("Users affected");
    expect(text).not.toContain("Culprit");
    expect(text).not.toContain("Environment");
    expect(text).not.toContain("release");
  });

  it("writes a breakdown as a heading and a table", () => {
    const text = descriptionOf(issue, [browsers]);

    expect(text).toContain("*Top browsers*");
    expect(text).toContain("||Browser||Events||Users||");
    expect(text).toContain("|Chrome 131|812|201|");
    expect(text).toContain("|Safari 17|244|90|");
  });

  it("skips a breakdown with no rows", () => {
    expect(descriptionOf(issue, [{ ...browsers, rows: [] }])).not.toContain("Top browsers");
  });

  it("escapes wiki markup characters so a table, a link and a code span stay whole", () => {
    const nasty = "a|b [c] {d} *e* _f_ ~g~ ^h^ +i+ ?j !k \\l";
    const escaped = "a\\|b \\[c\\] \\{d\\} \\*e\\* \\_f\\_ \\~g\\~ \\^h\\^ \\+i\\+ \\?j \\!k \\\\l";
    const text = descriptionOf(
      { ...issue, culprit: nasty, firstSeenRelease: nasty, tags: { ...issue.tags, environment: nasty, release: nasty } },
      [{ title: nasty, column: nasty, rows: [{ value: nasty, events: 1, users: 1 }] }],
    );

    expect(text).toContain(`|*Environment*|${escaped}|`);
    expect(text).toContain(`|*Culprit*|{{${escaped}}}|`);
    expect(text).toContain(`||${escaped}||Events||Users||`);
    expect(text).toContain(`|${escaped}|1|1|`);
    expect(text).toContain(`*${escaped}*`);
    for (const line of text.split("\n").filter((line) => line.startsWith("|")))
      expect(line.replace(/\\./g, "").split("|").filter(Boolean).length).toBeLessThanOrEqual(3);
  });

  it("never writes an empty cell, which Jira reads as a header delimiter", () => {
    const text = descriptionOf(issue, [{ title: "T", column: "C", rows: [{ value: "", events: 1, users: 1 }] }]);

    expect(text.split("\n").filter((line) => line.startsWith("|") && !line.startsWith("||"))).not.toContainEqual(expect.stringContaining("||"));
    expect(text).toContain("| |1|1|");
  });

  it("keeps a multi-line or very long value to one short line", () => {
    const text = descriptionOf({ ...issue, culprit: `a\nb\n${"x".repeat(500)}` });
    const culprit = text.split("\n").find((line) => line.includes("*Culprit*"))!;

    expect(culprit.length).toBeLessThan(160);
  });

  it("stays under 2000 characters, with a long site and huge content", () => {
    const site = { ...jira, siteUrl: `https://${"h".repeat(60)}.atlassian.net` };
    const huge: TagBreakdown[] = [1, 2, 3].map((n) => ({
      title: `T${n}`,
      column: "C",
      rows: Array.from({ length: 3 }, (_, i) => ({ value: "v".repeat(300) + i, events: 1, users: 1 })),
    }));

    const href = jiraNewIssueUrl({ ...issue, message: "✓".repeat(500), culprit: "c".repeat(500) }, issueUrl, site, huge);

    expect(href.length).toBeLessThanOrEqual(2000);
    expect(new URL(href).searchParams.get("description")).toContain(`[Open in Benemetrics (${id})|${issueUrl}]`);
  });

  it("drops whole breakdowns from the end before the link or the facts", () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({ value: "v".repeat(100) + i, events: 1, users: 1 }));
    const href = jiraNewIssueUrl(issue, issueUrl, jira, [
      { title: "First", column: "C", rows },
      { title: "Second", column: "C", rows: Array.from({ length: 30 }, (_, i) => ({ value: "w".repeat(100) + i, events: 1, users: 1 })) },
    ]);
    const text = new URL(href).searchParams.get("description")!;

    expect(href.length).toBeLessThanOrEqual(2000);
    expect(text).toContain("*First*");
    expect(text).not.toContain("Second");
    expect(text).toContain("|*Events*|42|");
  });
});
