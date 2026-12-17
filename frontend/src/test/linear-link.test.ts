import { describe, expect, it } from "bun:test";
import type { Issue } from "../lib/data";
import { linearNewIssueUrl } from "../lib/linear-link";
import { BREAKDOWNS as LINEAR_BREAKDOWNS, type TagBreakdown } from "../lib/tracker-breakdowns";

const id = "2f1c7d1e-0000-7000-8000-000000000001";
const issueUrl = `https://bene.example/projects/p/apps/a/issues/${id}`;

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

const parsed = (view: Issue, breakdowns: TagBreakdown[] = []) =>
  new URL(linearNewIssueUrl(view, issueUrl, breakdowns));
const descriptionOf = (view: Issue, breakdowns: TagBreakdown[] = []) =>
  parsed(view, breakdowns).searchParams.get("description") ?? "";

describe("Linear new-issue link", () => {
  it("starts at linear.new with only title and description", () => {
    const url = parsed(issue);
    expect(url.origin + url.pathname).toBe("https://linear.new/");
    expect([...url.searchParams.keys()]).toEqual(["title", "description"]);
  });

  it("opens the team's form when the project is linked to a team", () => {
    const url = new URL(linearNewIssueUrl(issue, issueUrl, [], "ENG"));
    expect(url.origin + url.pathname).toBe("https://linear.app/team/ENG/new");
    expect([...url.searchParams.keys()]).toEqual(["title", "description"]);
  });

  it("encodes a team key that is not a plain word", () => {
    expect(new URL(linearNewIssueUrl(issue, issueUrl, [], "A/B?c")).pathname).toBe("/team/A%2FB%3Fc/new");
  });

  it("stays under 2000 characters with a team key", () => {
    const huge = "x".repeat(5000);
    const result = linearNewIssueUrl({ ...issue, message: huge, culprit: huge }, issueUrl, [], "ENG");
    expect(result.length).toBeLessThanOrEqual(2000);
    expect(new URL(result).searchParams.get("description")).toContain(issueUrl);
  });

  it("titles the ticket with the issue type and message", () => {
    expect(parsed(issue).searchParams.get("title")).toBe(
      "TypeError: Cannot read properties of undefined",
    );
  });

  it("keeps awkward characters intact in the title", () => {
    const message = "a&b #1 100% +1 ✓\nsecond line";
    expect(parsed({ ...issue, message }).searchParams.get("title")).toBe(`TypeError: ${message}`);
  });

  it("does not cut an emoji in half when it shortens the title", () => {
    const title = parsed({ ...issue, message: "😀".repeat(300) }).searchParams.get("title") ?? "";
    expect(title).not.toContain("�");
  });

  it("starts the description with a Markdown link holding the issue url and uuid", () => {
    const description = descriptionOf(issue);
    expect(description.split("\n")[0]).toBe(`[Open in Benemetrics](${issueUrl})`);
    expect(description).toContain(id);
  });

  it("lists events, users, dates, releases, environment and culprit in a table", () => {
    const description = descriptionOf(issue);
    expect(description).toContain("| | |\n|---|---|\n| Events | 42 |");
    for (const row of [
      "| Users affected | 17 |",
      "| First seen | 2026-11-01 · release 1.0.0 |",
      "| Last seen | 2026-11-12 · release 1.2.0 |",
      "| Environment | production |",
      "| Culprit | `CartSummary.computeTotal` |",
    ])
      expect(description).toContain(row);
  });

  it("has no stack trace", () => {
    const description = descriptionOf({
      ...issue,
      frames: [{ file: "src/cart.ts", fn: "add", line: 12, col: 3, inApp: true }],
    });
    expect(description).not.toContain("src/cart.ts");
    expect(description).not.toContain("Top frame");
  });

  it("leaves out users when there are none, and what the issue does not have", () => {
    const description = descriptionOf({
      ...issue,
      users: 0,
      culprit: "",
      firstSeenRelease: "",
      tags: { ...issue.tags, environment: "", release: "" },
    });
    expect(description).not.toContain("Users affected");
    expect(description).not.toContain("Culprit");
    expect(description).not.toContain("Environment");
    expect(description).not.toContain("release");
    expect(description).not.toContain("undefined");
    expect(description).toContain("| First seen | 2026-11-01 |");
    expect(description).toContain("| Last seen | 2026-11-12 |");
  });

  it("adds a table per breakdown with rows, and none for an empty one", () => {
    const description = descriptionOf(issue, [
      browsers,
      { title: "Top operating systems", column: "OS", rows: [] },
    ]);
    expect(description).toContain(
      "**Top browsers**\n\n| Browser | Events | Users |\n|---|---|---|\n| Chrome 131 | 812 | 201 |\n| Safari 17 | 244 | 90 |",
    );
    expect(description).not.toContain("Top operating systems");
  });

  it("escapes pipes and newlines in a tag value", () => {
    const description = descriptionOf(issue, [
      { ...browsers, rows: [{ value: "a|b\nc", events: 1, users: 1 }] },
    ]);
    expect(description).toContain("| a\\|b c | 1 | 1 |");
  });

  it("stays under 2000 characters and keeps the link when the content is huge", () => {
    const huge = "x".repeat(5000);
    const result = linearNewIssueUrl(
      { ...issue, message: huge, culprit: huge, tags: { ...issue.tags, environment: huge } },
      issueUrl,
      [{ ...browsers, rows: [{ value: huge, events: 1, users: 1 }] }],
    );
    expect(result.length).toBeLessThanOrEqual(2000);
    expect(new URL(result).searchParams.get("description")).toContain(issueUrl);
  });

  it("stays under 2000 characters when the title itself grows a lot once encoded", () => {
    const long = `https://${"h".repeat(60)}.example.com/projects/${id}/apps/${id}/issues/${id}`;
    const result = linearNewIssueUrl({ ...issue, message: "✓".repeat(200) }, long);
    expect(result.length).toBeLessThanOrEqual(2000);
    expect(new URL(result).searchParams.get("description")).toContain(long);
  });

  it("drops whole breakdowns from the end before the link or the facts", () => {
    const long = (title: string): TagBreakdown => ({
      title,
      column: "Value",
      rows: ["a", "b", "c"].map((letter) => ({ value: letter.repeat(120), events: 1, users: 1 })),
    });
    const result = linearNewIssueUrl(issue, issueUrl, [long("First"), long("Second"), long("Third")]);
    const description = new URL(result).searchParams.get("description") ?? "";
    expect(result.length).toBeLessThanOrEqual(2000);
    expect(description).toContain(issueUrl);
    expect(description).toContain("| Events | 42 |");
    expect(description).not.toContain("**Third**");
  });

  it("asks for two tags per platform, none for a service", () => {
    expect(LINEAR_BREAKDOWNS.frontend.map(({ key }) => key)).toEqual(["browser", "os"]);
    expect(LINEAR_BREAKDOWNS.mobile.map(({ key }) => key)).toEqual(["device", "os"]);
    expect(LINEAR_BREAKDOWNS.backend.map(({ key }) => key)).toEqual(["server_name", "runtime"]);
    expect(LINEAR_BREAKDOWNS.service).toEqual([]);
  });
});
