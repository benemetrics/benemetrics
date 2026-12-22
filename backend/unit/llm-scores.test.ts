import { describe, expect, it } from "bun:test";
import { type } from "arktype";
import { scoreBody, scoreRow } from "../domain/llm-scores";

const context = {
  projectId: "p",
  appId: "a",
  receivedAt: "2026-12-18T10:00:00.000Z",
};
const base = { traceId: "t".repeat(32), spanId: "s".repeat(16), name: "thumb" };

describe("scoreRow", () => {
  it("keeps a number as it is", () => {
    expect(scoreRow({ ...base, value: 0.75 }, "code", context)).toEqual({
      ...context,
      ...base,
      source: "code",
      value: 0.75,
      label: "",
      comment: "",
    });
  });

  it("stores a boolean as 1 or 0, labelled true or false", () => {
    expect(scoreRow({ ...base, value: true }, "user", context)).toMatchObject({ value: 1, label: "true" });
    expect(scoreRow({ ...base, value: false }, "user", context)).toMatchObject({ value: 0, label: "false" });
  });

  it("stores a category as its label, with no number", () => {
    expect(
      scoreRow({ ...base, value: "hallucination", comment: "made up a URL" }, "human", context),
    ).toMatchObject({ value: null, label: "hallucination", comment: "made up a URL" });
  });
});

describe("scoreBody", () => {
  const check = (body: unknown) => !(scoreBody(body) instanceof type.errors);

  it("accepts a number, a boolean or a category", () => {
    for (const value of [3, true, "good"]) expect(check({ ...base, value })).toBe(true);
  });

  it("refuses a missing or oversized field, and a source of its own", () => {
    for (const body of [
      { ...base },
      { ...base, value: 1, name: "" },
      { ...base, value: 1, name: "n".repeat(65) },
      { ...base, value: "" },
      { ...base, value: 1, comment: "c".repeat(2001) },
      { ...base, value: Infinity },
      { ...base, value: 1, source: "human" },
      { spanId: base.spanId, name: "x", value: 1 },
    ])
      expect(check(body)).toBe(false);
  });
});
