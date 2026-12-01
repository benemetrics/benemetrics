import { describe, expect, it } from "bun:test";
import { validateFlagVariants } from "@/lib/data";

describe("Flag variant validation", () => {
  it("forbids the variant key default", () =>
    expect(
      validateFlagVariants("boolean", [{ key: "Default", value: true, weight: 10 }]),
    ).toContain('"default" is reserved for the default arm.'));

  it("rejects duplicate variant keys", () =>
    expect(
      validateFlagVariants("boolean", [
        { key: "a", value: true, weight: 50 },
        { key: " a ", value: false, weight: 50 },
      ]),
    ).toContain("Variant keys must be unique."));
});
