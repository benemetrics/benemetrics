import { describe, expect, it } from "bun:test";
import { parseIssueUpdates, parseLiveMessages } from "../lib/live-events";

describe("live feed wire parsing", () => {
  it("parses newline-batched envelopes and ignores junk", () => {
    expect(parseLiveMessages("not json")).toEqual([]);
    expect(parseLiveMessages("[]")).toEqual([]);
    const envelope = (id: string) =>
      JSON.stringify({
        id,
        envelopeHeader: "{}",
        envelopeItems: "[]",
      });
    const parsed = parseLiveMessages(`${envelope("a")}\n${envelope("b")}\n`);
    expect(parsed.map((message) => message["id"])).toEqual(["a", "b"]);
  });

  it("parses issue-delta payloads", () => {
    expect(parseIssueUpdates("nope")).toBeNull();
    expect(
      parseIssueUpdates(
        JSON.stringify({
          issues: [{ id: "i1", fingerprint: "fp", title: "Boom" }],
          receivedAt: "2026-11-12T10:00:00.000Z",
        }),
      ),
    ).toEqual({
      issues: [{ id: "i1", fingerprint: "fp", title: "Boom" }],
      receivedAt: "2026-11-12T10:00:00.000Z",
    });
  });
});
