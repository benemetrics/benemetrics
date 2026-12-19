/**
 * Unit Test: the issue query grammar (pure).
 *
 * Covers the keys, the negation, the quoting, the time values and the
 * error cases. No database.
 */

import { describe, it, expect } from "bun:test";
import { parseIssueFilters, parseIssueQuery } from "../lib/issue-query";

function expectBad(query: string) {
  let message = "";
  try {
    parseIssueQuery(query);
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  expect(message).toContain("Invalid issue query");
  return message;
}

describe("Issue query grammar", () => {
  it("parses a status term", () => {
    expect(parseIssueQuery("is:unresolved")).toEqual([
      { kind: "status", value: "unresolved", negated: false },
    ]);
  });

  it("searches a quoted pipe as free text", () => {
    expect(parseIssueQuery('"a | b"')).toEqual([{ kind: "text", value: "a | b", negated: false }]);
  });

  it("rejects the OR separator", () => {
    expectBad("is:unresolved | is:resolved");
  });

  it("lowercases the status and the level", () => {
    expect(parseIssueQuery("is:RESOLVED")[0]).toMatchObject({ value: "resolved" });
    expect(parseIssueQuery("level:WARNING")[0]).toMatchObject({ value: "warning" });
  });

  it("parses every key", () => {
    expect(parseIssueQuery("release:2.3.1")[0]).toMatchObject({ kind: "release" });
    expect(parseIssueQuery("user:alice@example.com")[0]).toMatchObject({
      kind: "user",
      value: "alice@example.com",
    });
    expect(parseIssueQuery("tag:tier:gold")[0]).toMatchObject({
      kind: "tag",
      key: "tier",
      value: "gold",
    });
    expect(parseIssueQuery('tag:tier:"gold status"')[0]).toMatchObject({
      kind: "tag",
      key: "tier",
      value: "gold status",
    });
    expect(parseIssueQuery('tag:"tier:gold status"')[0]).toMatchObject({
      kind: "tag",
      key: "tier",
      value: "gold status",
    });
    expect(parseIssueQuery("event.type:error")[0]).toMatchObject({ kind: "eventType" });
    expect(parseIssueQuery("timesSeen:>100")[0]).toMatchObject({
      kind: "timesSeen",
      operator: ">",
      value: 100,
    });
  });

  it("accepts both negation forms", () => {
    expect(parseIssueQuery("!is:resolved")[0]).toMatchObject({ negated: true });
    expect(parseIssueQuery("-level:warning")[0]).toMatchObject({ negated: true });
  });

  it("treats a token without a key as free text", () => {
    expect(parseIssueQuery("TypeError")[0]).toEqual({
      kind: "text",
      value: "TypeError",
      negated: false,
    });
    expect(parseIssueQuery("!TypeError")[0]).toEqual({
      kind: "text",
      value: "TypeError",
      negated: true,
    });
  });

  it("keeps a quoted colon literal", () => {
    expect(parseIssueQuery('"https://api.example.com"')[0]).toEqual({
      kind: "text",
      value: "https://api.example.com",
      negated: false,
    });
  });

  it("treats a bare timesSeen as an exact count", () => {
    expect(parseIssueQuery("timesSeen:42")[0]).toMatchObject({
      operator: "=",
      value: 42,
    });
  });

  it("parses several terms", () => {
    const terms = parseIssueQuery("is:unresolved user:checkout timesSeen:>1 TypeError");
    expect(terms).toHaveLength(4);
    expect(terms[3]).toMatchObject({ kind: "text", value: "TypeError" });
  });

  it("parses environment and tag shortcut terms", () => {
    const terms = parseIssueQuery(
      "environment:production browser:chrome os:mac device:desktop flag:on handled:yes assignee:alice",
    );
    expect(terms[0]).toEqual({
      kind: "environment",
      value: "production",
      negated: false,
    });
    expect(
      terms.slice(1).map((term) => (term.kind === "tag" ? `${term.key}:${term.value}` : term.kind)),
    ).toEqual([
      "browser:chrome",
      "os:mac",
      "device:desktop",
      "flag:on",
      "handled:yes",
      "assignee:alice",
    ]);
  });

  it("rejects an unknown key", () => {
    expectBad("nope:1");
  });

  it("rejects an operator outside the count key", () => {
    expectBad("level:>warning");
    expectBad("is:>resolved");
  });

  it("rejects negation of the count term", () => {
    expectBad("!timesSeen:>5");
  });

  it("rejects a reserved key", () => {
    const message = expectBad("assigned:someone");
    expect(message).toContain("unsupported term");
  });

  it("rejects an unknown status, level and event type", () => {
    expectBad("is:nope");
    expectBad("level:nope");
    expectBad("event.type:nope");
  });

  it("rejects a malformed number", () => {
    expectBad("timesSeen:many");
  });

  it("rejects an unterminated quote", () => {
    expectBad('"unterminated');
  });

  it("rejects an empty negated term", () => {
    expectBad("!");
  });
});

describe("Issue filter mapping", () => {
  it("maps positive and negated terms to the API fields", () => {
    const filter = parseIssueFilters(
      "is:unresolved !is:ignored level:error !level:info user:alice !release:1.2.3 browser:chrome event.type:error !TypeError timesSeen:>5",
    );
    expect(filter).toEqual({
      statuses: ["unresolved"],
      excludedStatuses: ["ignored"],
      levels: ["error"],
      excludedLevels: ["info"],
      users: ["alice"],
      excludedReleases: ["1.2.3"],
      tags: ["browser:chrome"],
      types: ["error"],
      excludedText: ["TypeError"],
      timesSeenMin: "6",
    });
  });

  it("normalizes timesSeen to a range", () => {
    expect(parseIssueFilters("timesSeen:>5").timesSeenMin).toBe("6");
    expect(parseIssueFilters("timesSeen:>=5").timesSeenMin).toBe("5");
    expect(parseIssueFilters("timesSeen:<5").timesSeenMax).toBe("4");
    expect(parseIssueFilters("timesSeen:<=5").timesSeenMax).toBe("5");
    expect(parseIssueFilters("timesSeen:5")).toMatchObject({
      timesSeenMin: "5",
      timesSeenMax: "5",
    });
  });

  it("returns one empty filter for an empty query", () => {
    expect(parseIssueFilters("")).toEqual({});
  });
});
