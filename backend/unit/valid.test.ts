import { expect, test } from "bun:test";
import { sentryEvent } from "../protocol/sentry";
import { valid } from "../protocol/valid";

const payload = () => ({ extra: 1, exception: { values: [{ type: "Error", extra: 1, stacktrace: { frames: [{ filename: "a.js", lineno: 1, junk: true }] } }] } });

test("an ingest payload is validated without being copied, and keeps the keys the schema does not declare", () => {
  const input = payload();
  const descriptors = Object.getOwnPropertyDescriptors;
  let copies = 0;
  Object.getOwnPropertyDescriptors = ((value: object) => (copies++, descriptors(value))) as typeof descriptors;
  try {
    expect(valid(sentryEvent, input, "event")).toBe(input);
  } finally {
    Object.getOwnPropertyDescriptors = descriptors;
  }
  expect(copies).toBe(0);
  expect(input).toEqual(payload());
});

test("a payload that breaks the schema is a 400 that names the problem", () => {
  try {
    valid(sentryEvent, { level: 42 }, "event");
    throw new Error("accepted");
  } catch (error) {
    expect((error as { code: number }).code).toBe(400);
    expect(JSON.stringify((error as { response: unknown }).response)).toContain("Invalid event");
  }
  expect(() => valid(sentryEvent, [1], "event")).toThrow();
});
