import { describe, expect, it, spyOn } from "bun:test";
import { appDAO } from "db/dao/apps";
import { featureFlagDAO, type FeatureFlagRow } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { scopeDAO } from "db/dao/permissions/scope";
import { flagExposureDAO } from "clickhouse/dao/flag-exposures";
import { flagMetricDAO } from "clickhouse/dao/flag-metrics";
import {
  evaluateFlag,
  isSegmentMatch,
  matchedSegmentIds,
} from "../domain/flag-evaluation";
import { computeResults } from "../domain/flag-stats";
import * as flagStats from "../domain/flag-stats";
import { nats } from "../nats";
import { api } from "../api";
import { call, signIn } from "./helpers";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const publicKey = "0".repeat(32);
const audience = "0190f5a0-0000-7000-8000-00000000000b";
const arms = [
  { key: "control", name: "Control", value: "control", weight: 50 },
  { key: "treatment", name: "Treatment", value: "treatment", weight: 50 },
];

function makeFlag(overrides: Partial<FeatureFlagRow> = {}): FeatureFlagRow {
  return {
    id: crypto.randomUUID(),
    key: "checkout",
    description: "",
    type: "string",
    value: "control",
    variants: arms,
    segments: [audience],
    status: "active",
    projectId,
    primaryMetric: "conversion",
    updatedAt: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

const matchAttr = (operator: string, ruleValue: unknown, userValue: unknown) =>
  isSegmentMatch(
    [{ attribute: "user.attr", operator, value: ruleValue }],
    "user-1",
    { attr: userValue },
  );

describe("targeting operators", () => {
  it("compares strings, sets and numbers, coercing rule text to typed values", () => {
    for (const [operator, user, rule, match] of [
      ["equals", "a", "a", true],
      ["equals", "a", "b", false],
      ["not_equals", "a", "b", true],
      ["not_equals", "a", "a", false],
      // Rule text coerces, so UI strings match typed SDK context values.
      ["equals", true, "true", true],
      ["equals", "true", true, true],
      ["equals", 42, "42", true],
      ["equals", "007", 7, false],
      ["not_equals", true, "true", false],
      ["contains", "hello", "ell", true],
      ["contains", "hello", "zzz", false],
      ["not_contains", "hello", "zzz", true],
      ["not_contains", "hello", "ell", false],
      ["starts_with", "hello", "he", true],
      ["starts_with", "hello", "lo", false],
      ["ends_with", "hello", "lo", true],
      ["ends_with", "hello", "he", false],
      ["in", "a", ["a", "b"], true],
      ["in", "c", ["a", "b"], false],
      ["not_in", "c", ["a", "b"], true],
      ["not_in", "a", ["a", "b"], false],
      ["in", true, ["true", "x"], true],
      ["in", "007", [7], false],
      ["greater_than", 10, 5, true],
      ["greater_than", 5, 10, false],
      ["less_than", 5, 10, true],
      ["less_than", 10, 5, false],
      ["greater_than_or_equal", 10, 10, true],
      ["greater_than_or_equal", 9, 10, false],
      ["less_than_or_equal", 10, 10, true],
      ["less_than_or_equal", 11, 10, false],
    ] as const)
      expect([operator, user, rule, matchAttr(operator, rule, user)]).toEqual([
        operator,
        user,
        rule,
        match,
      ]);
  });

  it("treats a missing attribute and an unknown operator as no match", () => {
    expect(
      isSegmentMatch(
        [{ attribute: "user.missing", operator: "equals", value: "x" }],
        "u",
      ),
    ).toBe(false);
    expect(matchAttr("between", "x", "x")).toBe(false);
  });

  it("reads an unprefixed attribute from the context, and user.id as the targeting key", () => {
    expect(
      isSegmentMatch(
        [{ attribute: "country", operator: "equals", value: "US" }],
        "u",
        { country: "US" },
      ),
    ).toBe(true);
    expect(
      isSegmentMatch(
        [{ attribute: "user.id", operator: "equals", value: "target-user" }],
        "target-user",
      ),
    ).toBe(true);
  });

  it("matches every rule, or any with match any; no rules match everyone", () => {
    const rules = [
      { attribute: "user.plan", operator: "equals", value: "pro" },
      { attribute: "user.plan", operator: "equals", value: "beta" },
    ];
    expect(isSegmentMatch(rules, "u", { plan: "beta" }, "any")).toBe(true);
    expect(isSegmentMatch(rules, "u", { plan: "free" }, "any")).toBe(false);
    expect(isSegmentMatch(rules, "u", { plan: "beta" })).toBe(false);
    expect(isSegmentMatch([], "u", undefined, "any")).toBe(true);
    expect(isSegmentMatch([], "u")).toBe(true);
  });
});

describe("matchedSegmentIds", () => {
  it("keeps the project's segments whose rules the user matches", async () => {
    const segment = (id: string, rules: unknown[], match = "all") => ({
      id,
      projectId,
      name: id,
      description: "",
      match,
      rules,
      updatedAt: "2026-12-09T00:00:00.000Z",
    });
    const listForScope = spyOn(segmentDAO, "listForScope").mockResolvedValue([
      segment("pro", [
        { attribute: "user.plan", operator: "equals", value: "pro" },
      ]),
      segment("everyone", []),
      segment(
        "any",
        [
          { attribute: "user.plan", operator: "equals", value: "beta" },
          { attribute: "user.plan", operator: "equals", value: "pro" },
        ],
        "any",
      ),
    ] as never);

    expect(await matchedSegmentIds(projectId, "u", { plan: "pro" })).toEqual(
      new Set(["pro", "everyone", "any"]),
    );
    expect(await matchedSegmentIds(projectId, "u", { plan: "free" })).toEqual(
      new Set(["everyone"]),
    );
    expect(listForScope).toHaveBeenCalledWith(projectId, undefined);
  });

  it("walks the project's segments a page at a time", async () => {
    const segments = Array.from({ length: 201 }, (_, i) => ({
      id: `s-${String(i).padStart(3, "0")}`,
      match: "all",
      rules: [],
    }));
    const listForScope = spyOn(segmentDAO, "listForScope")
      .mockResolvedValueOnce(segments.slice(0, 200) as never)
      .mockResolvedValueOnce(segments.slice(200) as never);

    expect((await matchedSegmentIds(projectId, "u")).size).toBe(201);
    expect(listForScope.mock.calls).toEqual([
      [projectId, undefined],
      [projectId, "s-199"],
    ]);
  });
});

describe("evaluateFlag", () => {
  const inAudience = new Set([audience]);

  it("serves the default to anyone outside every attached group", () => {
    for (const [flag, matched] of [
      [makeFlag({ segments: [] }), new Set<string>()],
      [makeFlag(), new Set(["another"])],
    ] as const)
      expect(evaluateFlag(flag, "u", matched)).toEqual({
        variantKey: "default",
        value: "control",
        reason: "DEFAULT",
      });
  });

  it("splits the audience by weight, the same way for the same user", () => {
    const flag = makeFlag();
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const result = evaluateFlag(flag, `user-${i}`, inAudience);
      expect(result.reason).toBe("SPLIT");
      expect(evaluateFlag(flag, `user-${i}`, inAudience)).toEqual(result);
      seen.add(result.variantKey);
    }
    expect(seen).toEqual(new Set(["control", "treatment"]));
  });

  it("serves the flag default with no arms, no weight, or the unweighted remainder", () => {
    const value = (variants: FeatureFlagRow["variants"], key = "u") =>
      evaluateFlag(makeFlag({ variants }), key, inAudience);
    for (const variants of [[], [{ ...arms[1]!, weight: 0 }]])
      expect(value(variants)).toEqual({
        variantKey: "default",
        value: "control",
        reason: "SPLIT",
      });

    const seen = new Set<string>();
    const partial = [
      { ...arms[0]!, weight: 50 },
      { ...arms[1]!, weight: 30 },
    ];
    for (let i = 0; i < 40; i += 1)
      seen.add(value(partial, `remainder-${i}`).variantKey);
    expect(seen).toEqual(new Set(["control", "treatment", "default"]));
  });

  it("serves a full-weight arm to everyone, and sub-1% arms on permille buckets", () => {
    for (const key of ["a", "b", "c"])
      expect(
        evaluateFlag(
          makeFlag({ variants: [{ ...arms[1]!, weight: 100 }] }),
          key,
          inAudience,
        ).variantKey,
      ).toBe("treatment");

    const tiny = makeFlag({ variants: [{ ...arms[1]!, weight: 0.4 }] });
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i += 1)
      seen.add(evaluateFlag(tiny, `tiny-${i}`, inAudience).variantKey);
    // 0.4% serves ~4 in 1000: on %100 buckets this arm could never serve.
    expect(seen).toEqual(new Set(["treatment", "default"]));
  });
});

describe("computeResults", () => {
  const counts = (flagId: string, control: number, treatment: number) => [
    { flagId, variantKey: "control", count: control },
    { flagId, variantKey: "treatment", count: treatment },
  ];

  it("finds a significant winner against the arm serving the default", async () => {
    const flag = makeFlag();
    spyOn(flagExposureDAO, "countByFlags").mockResolvedValue(
      counts(flag.id, 100, 100),
    );
    spyOn(flagMetricDAO, "countByFlags").mockResolvedValue([
      ...counts(flag.id, 20, 100).map((row) => ({
        ...row,
        metricName: "conversion",
      })),
      // Another metric never counts toward the primary one.
      { flagId: flag.id, variantKey: "control", count: 100, metricName: "x" },
    ]);

    const results = (await computeResults([flag]))[flag.id]!;
    const [control, treatment] = results.variants;
    expect(control).toMatchObject({ participants: 100, conversionRate: 0.2 });
    expect(control!.pValue).toBeUndefined();
    expect(treatment).toMatchObject({
      participants: 100,
      conversionRate: 1,
      isSignificant: true,
      relativeImprovement: 4,
    });
    expect(treatment!.pValue).toBeLessThan(0.01);
    expect(treatment!.confidenceInterval).toHaveLength(2);
    expect(results.recommendation).toEqual({
      winner: "treatment",
      confidence: "high",
      action: "implement",
    });
  });

  it("recommends continuing at equal rates, and shows the default arm's servings", async () => {
    const flag = makeFlag();
    spyOn(flagExposureDAO, "countByFlags").mockResolvedValue([
      ...counts(flag.id, 50, 50),
      { flagId: flag.id, variantKey: "default", count: 3 },
    ]);
    spyOn(flagMetricDAO, "countByFlags").mockResolvedValue(
      counts(flag.id, 25, 25).map((row) => ({
        ...row,
        metricName: "conversion",
      })),
    );

    const results = (await computeResults([flag]))[flag.id]!;
    expect(results.variants.map(({ key }) => key)).toEqual([
      "control",
      "treatment",
      "default",
    ]);
    expect(results.variants[1]!.isSignificant).toBe(false);
    expect(results.recommendation).toEqual({
      confidence: "low",
      action: "continue",
    });
  });
});

/** An SDK request under the app's public key, in the query or a header. */
function sdk(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return api.handle(
    new Request(`http://unit${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}
const withKey = (path: string) =>
  `${path}${path.includes("?") ? "&" : "?"}sentry_key=${publicKey}`;

function sdkApp() {
  spyOn(appDAO, "findByPublicKey").mockResolvedValue({
    id: crypto.randomUUID(),
    projectId,
    publicKey,
  } as never);
  spyOn(segmentDAO, "listForScope").mockResolvedValue([
    { id: audience, projectId, match: "all", rules: [] },
  ] as never);
  return spyOn(flagExposureDAO, "record").mockResolvedValue();
}

describe("OFREP evaluation", () => {
  it("takes the key in the query or X-Sentry-Auth, never X-API-Key or Bearer (401)", async () => {
    sdkApp();
    spyOn(featureFlagDAO, "configVersion").mockResolvedValue('"v1"');
    spyOn(featureFlagDAO, "listForScope").mockResolvedValue([]);
    const body = { context: { targetingKey: "u" } };

    expect((await sdk(withKey("/ofrep/v1/evaluate/flags"), body)).status).toBe(
      200,
    );
    expect(
      (
        await sdk("/ofrep/v1/evaluate/flags", body, {
          "x-sentry-auth": `Sentry sentry_key=${publicKey}`,
        })
      ).status,
    ).toBe(200);
    for (const header of <Record<string, string>[]>[
      { "x-api-key": publicKey },
      { authorization: `Bearer ${publicKey}` },
    ])
      expect((await sdk("/ofrep/v1/evaluate/flags", body, header)).status).toBe(
        401,
      );
  });

  it("evaluates the project's flags, logging exposures for active ones only", async () => {
    const record = sdkApp();
    spyOn(featureFlagDAO, "configVersion").mockResolvedValue('"v1"');
    const active = makeFlag();
    const draft = makeFlag({ key: "draft", status: "draft" });
    const listForScope = spyOn(
      featureFlagDAO,
      "listForScope",
    ).mockResolvedValue([active, draft]);

    const response = await sdk(withKey("/ofrep/v1/evaluate/flags"), {
      context: { targetingKey: "u" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe('"v1"');
    expect(response.headers.get("last-modified")).toBeNull();
    const { flags, metadata, eventStreams } = (await response.json()) as {
      flags: Array<{ key: string; reason: string; variant: string }>;
      metadata: unknown;
      eventStreams: Array<{ url: string }>;
    };
    expect(listForScope).toHaveBeenCalledWith(projectId, undefined);
    const served = evaluateFlag(active, "u", new Set([audience]));
    expect(flags).toEqual([
      {
        key: "checkout",
        value: served.value,
        reason: "SPLIT",
        variant: served.variantKey,
        metadata: { flagType: "string" },
      },
      {
        key: "draft",
        value: "control",
        reason: "DISABLED",
        variant: "default",
        metadata: { flagType: "string" },
      },
    ] as never);
    expect(metadata).toEqual({ version: '"v1"' });
    expect(eventStreams[0]!.url).toContain(`sentry_key=${publicKey}`);
    expect(record).toHaveBeenCalledWith([
      expect.objectContaining({
        flagId: active.id,
        userId: "u",
        variantKey: served.variantKey,
      }),
    ]);
  });

  it("answers a matching ETag with an empty 304", async () => {
    sdkApp();
    spyOn(featureFlagDAO, "configVersion").mockResolvedValue('"v1"');
    const listForScope = spyOn(featureFlagDAO, "listForScope");
    const body = { context: { targetingKey: "u" } };

    for (const [path, headers] of [
      [withKey("/ofrep/v1/evaluate/flags"), { "if-none-match": '"v1"' }],
      [withKey("/ofrep/v1/evaluate/flags"), { "if-none-match": 'W/"v1"' }],
      [withKey('/ofrep/v1/evaluate/flags?flagConfigEtag="v1"'), {}],
    ] as const) {
      const response = await sdk(path, body, headers);
      expect(response.status).toBe(304);
      expect(await response.text()).toBe("");
    }
    expect(listForScope).not.toHaveBeenCalled();
  });

  it("evaluates one flag like the bulk route, and answers an unknown key with FLAG_NOT_FOUND (404)", async () => {
    sdkApp();
    const flag = makeFlag();
    const find = spyOn(featureFlagDAO, "findByKeyForScope").mockResolvedValue(
      flag,
    );

    const response = await sdk(withKey("/ofrep/v1/evaluate/flags/checkout"), {
      context: { targetingKey: "user-1" },
    });
    expect(response.status).toBe(200);
    const served = evaluateFlag(flag, "user-1", new Set([audience]));
    expect(await response.json()).toMatchObject({
      key: "checkout",
      variant: served.variantKey,
      reason: "SPLIT",
    });
    expect(find).toHaveBeenCalledWith("checkout", projectId);

    // No targeting key buckets the empty key.
    const anonymous = await sdk(withKey("/ofrep/v1/evaluate/flags/checkout"), {
      context: {},
    });
    expect(await anonymous.json()).toMatchObject({
      variant: evaluateFlag(flag, "", new Set([audience])).variantKey,
    });

    find.mockResolvedValue(undefined);
    const missing = await sdk(withKey("/ofrep/v1/evaluate/flags/missing"), {});
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      key: "missing",
      errorCode: "FLAG_NOT_FOUND",
    });
  });
});

describe("flag tracking", () => {
  it("records the conversion under the user's current bucket, with its exposure", async () => {
    const recordExposure = sdkApp();
    const flag = makeFlag();
    spyOn(featureFlagDAO, "findByKeyForScope").mockResolvedValue(flag);
    const recordMetric = spyOn(flagMetricDAO, "record").mockResolvedValue();

    const response = await sdk(withKey("/api/benemetrics/flags/track"), {
      flagKey: "checkout",
      userId: "ghost",
      metric: "conversion",
    });
    expect(response.status).toBe(200);
    const { variantKey } = evaluateFlag(flag, "ghost", new Set([audience]));
    expect(await response.json()).toEqual({ flagKey: "checkout", variantKey });
    expect(recordExposure).toHaveBeenCalledWith([
      expect.objectContaining({ flagId: flag.id, userId: "ghost", variantKey }),
    ]);
    expect(recordMetric).toHaveBeenCalledWith(
      expect.objectContaining({
        flagId: flag.id,
        userId: "ghost",
        variantKey,
        metricName: "conversion",
        value: 1,
      }),
    );
  });

  it("answers an unknown flag with 404 and an inactive one with 400", async () => {
    sdkApp();
    const find = spyOn(featureFlagDAO, "findByKeyForScope").mockResolvedValue(
      undefined,
    );
    const recordMetric = spyOn(flagMetricDAO, "record");
    const body = { flagKey: "checkout", userId: "u", metric: "conversion" };

    expect(
      (await sdk(withKey("/api/benemetrics/flags/track"), body)).status,
    ).toBe(404);
    find.mockResolvedValue(makeFlag({ status: "paused" }));
    expect(
      (await sdk(withKey("/api/benemetrics/flags/track"), body)).status,
    ).toBe(400);
    expect(recordMetric).not.toHaveBeenCalled();
  });

  it("keeps results off the SDK surface", async () => {
    for (const path of ["results", "users", "user/u"])
      expect(
        (
          await api.handle(
            new Request(`http://unit/api/benemetrics/flags/f/${path}`),
          )
        ).status,
      ).toBe(404);
  });
});

describe("flag results and promote", () => {
  const flagPath = (flag: FeatureFlagRow) =>
    `/api/projects/${projectId}/feature-flags/${flag.id}`;
  function admin(flag: FeatureFlagRow) {
    signIn();
    spyOn(scopeDAO, "check").mockResolvedValue({ writable: true });
    spyOn(featureFlagDAO, "findById").mockResolvedValue(flag);
    spyOn(nats, "publish").mockReturnValue(undefined as never);
  }
  const significant = (flag: FeatureFlagRow) =>
    spyOn(flagStats, "computeResults").mockResolvedValue({
      [flag.id]: {
        featureFlagId: flag.id,
        primaryMetric: "conversion",
        variants: [
          { key: "control", isSignificant: false },
          { key: "treatment", isSignificant: true },
        ],
        recommendation: { winner: "treatment" },
      },
    } as never);

  it("serves every flag's results on the admin surface", async () => {
    signIn();
    spyOn(scopeDAO, "check").mockResolvedValue({ writable: false });
    const flag = makeFlag();
    spyOn(featureFlagDAO, "listForScope").mockResolvedValue([flag]);
    const results = significant(flag);

    const response = await call(
      "GET",
      `/api/projects/${projectId}/feature-flags/results`,
    );
    expect(response.status).toBe(200);
    expect(Object.keys(await response.json())).toEqual([flag.id]);
    expect(results).toHaveBeenCalledWith([flag]);
  });

  it("retires every arm and serves the winner's value", async () => {
    const flag = makeFlag();
    admin(flag);
    significant(flag);
    spyOn(featureFlagDAO, "updateMerged").mockImplementation((async (
      _id: string,
      build: (row: FeatureFlagRow) => object,
    ) => ({ ...flag, ...build(flag) })) as never);

    for (const body of [{ key: "treatment" }, undefined]) {
      const response = await call("POST", `${flagPath(flag)}/promote`, body);
      expect(response.status).toBe(200);
      const promoted = (await response.json()) as FeatureFlagRow;
      expect(promoted.variants.map(({ weight }) => weight)).toEqual([0, 0]);
      expect(promoted.value).toBe("treatment");
    }
  });

  it("refuses an unknown, insignificant or non-string winner (400)", async () => {
    const flag = makeFlag();
    admin(flag);
    significant(flag);
    const update = spyOn(featureFlagDAO, "updateMerged");

    for (const body of [{ key: "nope" }, { key: "control" }, { key: 1 }])
      expect(
        (await call("POST", `${flagPath(flag)}/promote`, body)).status,
      ).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });
});
