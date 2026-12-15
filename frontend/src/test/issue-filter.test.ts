import { describe, expect, it } from "bun:test";
import type { Issue } from "@/lib/data";
import { issueFilterSuggestions, issueFilterValues } from "@/lib/issue-filter";

describe("Guided issue filters", () => {
  const issue = {
    title: "TypeError: boom",
    tags: { os: "macOS", environment: "production", release: "1.2.0", flag: "beta" },
  } as unknown as Issue;

  it("autocompletes keys then values for os, release and flag state", () => {
    expect(issueFilterSuggestions("TypeError o", [issue]).map((s) => s.insert)).toEqual([
      "TypeError os:",
    ]);
    expect(issueFilterSuggestions("flag:", [issue])[0]?.insert).toBe(`flag:${issue.tags.flag} `);
  });

  it("offers tag values actually present in issues", () => {
    expect(issueFilterValues("release", [issue])).toEqual([issue.tags.release]);
  });

  it("does not offer environment, is or assignee as filter keys", () => {
    const labels = issueFilterSuggestions("", [issue]).map((s) => s.label);
    expect(labels).not.toContain("environment:");
    expect(labels).not.toContain("is:");
    expect(labels).not.toContain("assignee:");
    expect(issueFilterSuggestions("env", [issue])).toEqual([]);
    expect(issueFilterSuggestions("assign", [issue])).toEqual([]);
  });
});
