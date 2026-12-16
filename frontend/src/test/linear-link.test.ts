import { describe, expect, it } from "bun:test";
import type { Issue } from "../lib/data";
import { linearNewIssueUrl } from "../lib/linear-link";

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
  tags: { environment: "", release: "", browser: "", os: "", device: "", flag: "", handled: "" },
};

const parsed = (view: Issue) => new URL(linearNewIssueUrl(view, issueUrl));

describe("Linear new-issue link", () => {
  it("starts at linear.new with only title and description", () => {
    const url = parsed(issue);
    expect(url.origin + url.pathname).toBe("https://linear.new/");
    expect([...url.searchParams.keys()]).toEqual(["title", "description"]);
  });

  it("titles the ticket with the issue type and message", () => {
    expect(parsed(issue).searchParams.get("title")).toBe(
      "TypeError: Cannot read properties of undefined",
    );
  });

  it("puts the issue url, with its uuid, on the first description line", () => {
    const description = parsed(issue).searchParams.get("description") ?? "";
    expect(description.split("\n")[0]).toContain(issueUrl);
    expect(description).toContain(id);
  });

  it("names the top in-app frame and the culprit", () => {
    const description =
      parsed({
        ...issue,
        frames: [
          { file: "node_modules/x.js", fn: "lib", line: 1, col: 1, inApp: false },
          { file: "src/cart.ts", fn: "add", line: 12, col: 3, inApp: true },
        ],
      }).searchParams.get("description") ?? "";
    expect(description).toContain("src/cart.ts:12");
    expect(description).toContain("add");
    expect(description).not.toContain("node_modules/x.js");
    expect(description).toContain("CartSummary.computeTotal");
  });

  it("keeps awkward characters intact", () => {
    const message = "a&b #1 100% +1 ✓\nsecond line";
    expect(parsed({ ...issue, message }).searchParams.get("title")).toBe(`TypeError: ${message}`);
  });

  it("stays under 2000 characters and keeps the issue url when the content is huge", () => {
    const huge = "x".repeat(5000);
    const result = linearNewIssueUrl(
      {
        ...issue,
        message: huge,
        culprit: huge,
        frames: [{ file: "src/a.ts", fn: huge, line: 1, col: 1, inApp: true }],
      },
      issueUrl,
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

  it("does not cut an emoji in half when it shortens the title", () => {
    const title = parsed({ ...issue, message: "😀".repeat(300) }).searchParams.get("title") ?? "";
    expect(title).not.toContain("\uFFFD");
  });

  it("leaves out what the issue does not have", () => {
    const description =
      parsed({ ...issue, culprit: "", message: "", frames: [] }).searchParams.get("description") ?? "";
    expect(description).not.toContain("undefined");
    expect(description).not.toMatch(/^- *$/m);
    expect(description).not.toContain("Culprit");
    expect(description).not.toContain("Top frame");
    expect(description).toContain(issueUrl);
  });
});
