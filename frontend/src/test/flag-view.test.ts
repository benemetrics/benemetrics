import { describe, expect, it } from "bun:test";
import {
  encodeDefaultValue,
  moveBoundary,
  parseFlagValue,
  parseWeight,
  remainder,
  toBackendRules,
  toFlagView,
  toSegmentView,
  type BackendFlag,
} from "../lib/flag-view";
import type { TargetingRule } from "../lib/data";
import type { FlagResults } from "shared/feature-flags";

const flag: BackendFlag = {
  id: "flag-1",
  key: "new-checkout",
  description: "One-page checkout",
  type: "boolean",
  value: "false",
  variants: [
    { key: "control", name: "control", value: false, weight: 50 },
    { key: "treatment", name: "treatment", value: true, weight: 50 },
  ],
  segments: ["segment-1"],
  status: "active",
  primaryMetric: "checkout_conversion",
  measurementVersion: "",
  projectId: "project-1",
  updatedAt: "2026-11-12T10:00:00.000Z",
};

const results: FlagResults = {
  featureFlagId: "flag-1",
  primaryMetric: "checkout_conversion",
  variants: [
    {
      key: "control",
      name: "control",
      participants: 100,
      conversions: 5,
      conversionRate: 0.05,
      confidenceInterval: [0.02, 0.09],
    },
    {
      key: "treatment",
      name: "treatment",
      participants: 100,
      conversions: 10,
      conversionRate: 0.1,
      confidenceInterval: [0.06, 0.15],
      pValue: 0.01,
      isSignificant: true,
      relativeImprovement: 1,
    },
  ],
  recommendation: { winner: "treatment", confidence: "high", action: "implement" },
};

describe("feature flag mapping", () => {
  it("maps the wire flag and its results into the UI view shape", () => {
    expect(toFlagView(flag, results)).toMatchObject({
      flagId: "flag-1",
      key: "new-checkout",
      type: "boolean",
      status: "active",
      defaultValue: false,
      groups: ["segment-1"],
      primaryMetric: "checkout_conversion",
      winner: "treatment",
      pValue: 0.01,
      significance: 0.95,
      variants: [
        {
          key: "control",
          value: false,
          weight: 50,
          exposures: 100,
          conversions: 5,
          conversion: 0.05,
        },
        {
          key: "treatment",
          value: true,
          weight: 50,
          exposures: 100,
          conversions: 10,
          conversion: 0.1,
          isSignificant: true,
          relativeImprovement: 1,
        },
      ],
    });
  });

  it("reads the winner's stats, not the first arm's", () => {
    const view = toFlagView(flag, {
      ...results,
      variants: [
        { ...results.variants[1]!, key: "control", pValue: 0.4, isSignificant: false },
        { ...results.variants[0]!, key: "treatment", pValue: 0.2, isSignificant: false },
      ],
      recommendation: { winner: "treatment", confidence: "low", action: "continue" },
    });
    expect(view.winner).toBe("treatment");
    expect(view.pValue).toBe(0.2);
    expect(view.significance).toBeCloseTo(0.8);
  });

  it("serves a flag without variants or results as one default arm", () => {
    const view = toFlagView({ ...flag, variants: [] });
    expect(view.variants).toEqual([
      {
        key: "default",
        value: false,
        weight: 100,
        exposures: 0,
        conversions: 0,
        conversion: 0,
        errorRate: 0,
      },
    ]);
    expect(view).not.toHaveProperty("winner");
    expect(view.pValue).toBe(1);
  });

  it("encodes JSON defaults as strings and decodes them", () => {
    expect(encodeDefaultValue("json", { a: 1 })).toBe('{"a":1}');
    expect(parseFlagValue("json", '{"a":1}')).toEqual({ a: 1 });
    expect(parseFlagValue("boolean", "true")).toBe(true);
    expect(parseFlagValue("number", "4")).toBe(4);
  });

  it("maps UI rules back to backend operators", () => {
    const rules: TargetingRule[] = [
      {
        id: "r1",
        attribute: "user.plan",
        operator: "is one of",
        values: ["pro", "beta"],
      },
      {
        id: "r2",
        attribute: "context.os",
        operator: "contains",
        values: ["iOS"],
      },
      {
        id: "r3",
        attribute: "user.plan",
        operator: "is one of",
        values: ["pro"],
      },
      {
        id: "r4",
        attribute: "user.email",
        operator: "is not one of",
        values: ["a@x.com"],
      },
    ];
    const backend = toBackendRules(rules);
    expect(backend).toEqual([
      {
        attribute: "user.plan",
        operator: "in",
        value: ["pro", "beta"],
      },
      { attribute: "context.os", operator: "contains", value: "iOS" },
      { attribute: "user.plan", operator: "equals", value: "pro" },
      { attribute: "user.email", operator: "not_equals", value: "a@x.com" },
    ]);
  });

  it("maps a segment row and its rules to UI operators", () => {
    const segment = toSegmentView({
      id: "segment-1",
      projectId: "project-1",
      name: "Beta",
      description: null,
      match: "any",
      rules: [
        { attribute: "user.plan", operator: "in", value: ["pro", 2] },
        { attribute: "user.email", operator: "ends_with", value: "@x.com" },
        { attribute: "user.age", operator: "greater_than", value: null },
      ],
      flagCount: 2,
    } as never);
    expect(segment).toEqual({
      id: "segment-1",
      name: "Beta",
      description: "",
      match: "any",
      flagCount: 2,
      rules: [
        { id: "segment-1:0", attribute: "user.plan", operator: "is one of", values: ["pro", "2"] },
        { id: "segment-1:1", attribute: "user.email", operator: "ends with", values: ["@x.com"] },
        { id: "segment-1:2", attribute: "user.age", operator: "greater than", values: [] },
      ],
    });
  });
});

describe("flag traffic split", () => {
  it("default gets 100 minus the variant weights", () => expect(remainder([25, 10])).toBe(65));
  it('reads "1 in N" as 100/N', () => {
    expect(parseWeight("1 in 4")).toBe(25);
    expect(parseWeight("12.5%")).toBe(12.5);
    expect(parseWeight("abc")).toBeNull();
  });
});

describe("draggable split bar", () => {
  it("moving the default edge only trades with the first variant", () =>
    expect(moveBoundary([50, 50], 0, 20)).toEqual([30, 50]));
  it("moving between variants keeps default", () =>
    expect(moveBoundary([30, 30], 1, 80)).toEqual([40, 20]));
  it("cannot cross a neighbour", () => expect(moveBoundary([30, 30], 1, 10)).toEqual([0, 60]));
});
