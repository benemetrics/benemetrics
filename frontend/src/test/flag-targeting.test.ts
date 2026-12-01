import { describe, expect, it } from "bun:test";
import { parseTargetValues, validateGroupCondition } from "@/lib/flag-targeting";

describe("User group targeting", () => {
  it("parses comma/newline values without duplicates", () => {
    expect(parseTargetValues("a, b\na\n")).toEqual(["a", "b"]);
  });
  it("validates group conditions", () => {
    expect(
      validateGroupCondition({ attribute: "plan", operator: "is one of", values: ["x"] }),
    ).toMatch(/user/);
    expect(
      validateGroupCondition({ attribute: "user.age", operator: "greater than", values: ["x"] }),
    ).toMatch(/number/);
    expect(
      validateGroupCondition({ attribute: "user.id", operator: "is one of", values: [] }),
    ).toMatch(/value/);
    expect(
      validateGroupCondition({ attribute: "context.os", operator: "is one of", values: ["iOS"] }),
    ).toBeNull();
  });
  it("rejects multiple values for scalar operators", () => {
    expect(
      validateGroupCondition({ attribute: "user.email", operator: "contains", values: ["a", "b"] }),
    ).toMatch(/is one of/);
    expect(
      validateGroupCondition({ attribute: "user.email", operator: "contains", values: ["a"] }),
    ).toBeNull();
    expect(
      validateGroupCondition({
        attribute: "user.plan",
        operator: "is one of",
        values: ["pro", "beta"],
      }),
    ).toBeNull();
  });
});
