import { describe, expect, it } from "bun:test";
import {
  parseIssueUpdates,
  parseLiveMessages,
  toStoredEvent,
  type LiveEventItem,
} from "../lib/live-events";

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

  it("adapts a live event to the events-list row shape", () => {
    const item: LiveEventItem = {
      id: "e1",
      projectId: "p1",
      appId: "a1",
      itemTypes: ["event"],
      event: { message: "boom" },
      transaction: null,
      feedback: null,
      receivedAt: "2026-11-12T10:00:00.000Z",
      issueEvents: [],
    };
    expect(toStoredEvent(item)).toEqual({
      id: "e1",
      receivedAt: "2026-11-12T10:00:00.000Z",
      itemTypes: ["event"],
      event: { message: "boom" },
      transaction: null,
      feedback: null,
    });
  });
});
