import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { appDAO } from "db/dao/apps";
import { featureFlagDAO, type FeatureFlagRow, type ServingSegment } from "db/dao/feature-flags";
import { scopeDAO } from "db/dao/permissions/scope";
import { flagResultDAO } from "clickhouse/dao/flag-results";
import { evaluateFlag, isSegmentMatch, matchedSegmentIds } from "../domain/flag-evaluation";
import { computeResults, computeWinners } from "../domain/flag-stats";
import * as flagStats from "../domain/flag-stats";
import { metrics, nats, TOPICS } from "../nats";
import { api } from "../api";
import { ingest } from "../ingest";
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
    measurementVersion: "",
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
  it("evaluates targeting rules: operators coerce rule text to typed values, a missing attribute or unknown operator never matches, unprefixed attributes and user.id read from the context, and rules match all or any", () => {
    {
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
    }
    {
      mock.clearAllMocks();
      expect(
        isSegmentMatch(
          [{ attribute: "user.missing", operator: "equals", value: "x" }],
          "u",
        ),
      ).toBe(false);
      expect(matchAttr("between", "x", "x")).toBe(false);
    }
    {
      mock.clearAllMocks();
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
    }
    {
      mock.clearAllMocks();
      const rules = [
        { attribute: "user.plan", operator: "equals", value: "pro" },
        { attribute: "user.plan", operator: "equals", value: "beta" },
      ];
      expect(isSegmentMatch(rules, "u", { plan: "beta" }, "any")).toBe(true);
      expect(isSegmentMatch(rules, "u", { plan: "free" }, "any")).toBe(false);
      expect(isSegmentMatch(rules, "u", { plan: "beta" })).toBe(false);
      expect(isSegmentMatch([], "u", undefined, "any")).toBe(true);
      expect(isSegmentMatch([], "u")).toBe(true);
    }
  });
});

describe("matchedSegmentIds", () => {
  it("keeps the segments whose rules the user matches", () => {
    const segment = (
      id: string,
      rules: ServingSegment["rules"],
      match: "all" | "any" = "all",
    ): ServingSegment => ({ id, match, rules });
    const segments = [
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
    ];

    expect(matchedSegmentIds(segments, "u", { plan: "pro" })).toEqual(
      new Set(["pro", "everyone", "any"]),
    );
    expect(matchedSegmentIds(segments, "u", { plan: "free" })).toEqual(
      new Set(["everyone"]),
    );
  });
});

describe("evaluateFlag", () => {
  const inAudience = new Set([audience]);

  it("serves the default to anyone outside every attached group, and with no arms, no weight, or the unweighted remainder", () => {
    {
      for (const [flag, matched] of [
        [makeFlag({ segments: [] }), new Set<string>()],
        [makeFlag(), new Set(["another"])],
      ] as const)
        expect(evaluateFlag(flag, "u", matched)).toEqual({
          variantKey: "default",
          value: "control",
          reason: "DEFAULT",
        });
    }
    {
      mock.clearAllMocks();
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
    }
  });

  it("splits the audience by weight the same way for the same user, serves a full-weight arm to everyone and sub-1% arms on permille buckets, and splits the same users independently for flags with similar keys", () => {
    {
      const flag = makeFlag();
      const seen = new Set<string>();
      for (let i = 0; i < 50; i += 1) {
        const result = evaluateFlag(flag, `user-${i}`, inAudience);
        expect(result.reason).toBe("SPLIT");
        expect(evaluateFlag(flag, `user-${i}`, inAudience)).toEqual(result);
        seen.add(result.variantKey);
      }
      expect(seen).toEqual(new Set(["control", "treatment"]));
    }
    {
      mock.clearAllMocks();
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
    }
    {
      mock.clearAllMocks();
      const users = Array.from({ length: 300 }, (_, i) => `assign-user-${i}`);
      const armOf = (key: string, user: string) =>
        evaluateFlag(makeFlag({ key }), user, inAudience).variantKey;
      for (let n = 0; n < 200; n += 1) {
        const stamp = 1797377000000 + n * 1000;
        const same = users.filter(
          (user) => armOf(`left-${stamp}`, user) === armOf(`right-${stamp + 7}`, user),
        ).length;
        expect(same).toBeGreaterThan(105);
        expect(same).toBeLessThan(195);
      }
    }
  });
});

describe("computeResults", () => {
  it("finds a significant winner against the arm serving the default, and recommends continuing at equal rates", async () => {
    {
      const flag = makeFlag();
      const counts = spyOn(flagResultDAO, "countByFlags").mockResolvedValue([
        { flagId: flag.id, variantKey: "control", participants: 100, conversions: 20 },
        { flagId: flag.id, variantKey: "treatment", participants: 100, conversions: 100 },
      ]);
      const results = await computeResults(flag);
      expect(counts).toHaveBeenCalledWith(projectId, [flag]);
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
    }
    {
      mock.clearAllMocks();
      const flag = makeFlag();
      spyOn(flagResultDAO, "countByFlags").mockResolvedValue([
        { flagId: flag.id, variantKey: "control", participants: 50, conversions: 25 },
        { flagId: flag.id, variantKey: "treatment", participants: 50, conversions: 25 },
        { flagId: flag.id, variantKey: "default", participants: 3, conversions: 0 },
      ]);

      const results = await computeResults(flag);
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
    }
  });
});

describe("computeWinners", () => {
  it("names each flag's winner from one query, leaving out flags with none", async () => {
    const [winning, even] = [makeFlag(), makeFlag({ key: "even" })];
    const countByFlags = spyOn(flagResultDAO, "countByFlags").mockResolvedValue([
      { flagId: winning.id, variantKey: "control", participants: 100, conversions: 20 },
      { flagId: winning.id, variantKey: "treatment", participants: 100, conversions: 100 },
      { flagId: even.id, variantKey: "control", participants: 50, conversions: 25 },
      { flagId: even.id, variantKey: "treatment", participants: 50, conversions: 25 },
    ]);

    expect(await computeWinners([winning, even])).toEqual({
      [winning.id]: "treatment",
    });
    expect(countByFlags).toHaveBeenCalledWith(projectId, [winning, even]);
    // No flags, no query.
    countByFlags.mockClear();
    expect(await computeWinners([])).toEqual({});
    expect(countByFlags).not.toHaveBeenCalled();
  });
});

/** An SDK request under the app's public key, in the query or a header. */
function sdk(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return ingest.handle(
    new Request(`http://unit${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}
const withKey = (path: string) =>
  `${path}${path.includes("?") ? "&" : "?"}sentry_key=${publicKey}`;

/** The app's project serving `flags`, from the cache (a miss loads it). */
function sdkApp(flags: FeatureFlagRow[] = [], etag = '"v1"') {
  spyOn(appDAO, "findByPublicKey").mockResolvedValue({
    id: crypto.randomUUID(),
    projectId,
    publicKey,
  } as never);
  const config = spyOn(featureFlagDAO, "servingConfig").mockResolvedValue({
    flags,
    segments: [{ id: audience, match: "all", rules: [] }],
    etag,
  });
  return { config, push: spyOn(metrics, "push").mockResolvedValue() };
}

describe("OFREP evaluation", () => {
  it("takes the key in the query or X-Sentry-Auth, never X-API-Key or Bearer (401), and evaluates the project's flags logging exposures for active ones only", async () => {
    {
      sdkApp();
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
    }
    {
      mock.clearAllMocks();
      const active = makeFlag();
      const draft = makeFlag({ key: "draft", status: "draft" });
      const { config, push } = sdkApp([active, draft]);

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
      expect(config).toHaveBeenCalledWith(projectId);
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
      // One batch onto NATS, never awaited on ClickHouse.
      expect(push).toHaveBeenCalledWith(TOPICS.FLAG_EXPOSURES, [
        {
          projectId,
          flagId: active.id,
          measurementVersion: active.measurementVersion,
          userId: "u",
          variantKey: served.variantKey,
        },
      ]);
    }
  });

  it("answers a matching ETag with an empty 304 logging nothing, 404 once the project is gone, and evaluates one flag like the bulk route", async () => {
    {
      const { push } = sdkApp([makeFlag()]);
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
      expect(push).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      sdkApp().config.mockResolvedValue(undefined);
      expect(
        (
          await sdk(withKey("/ofrep/v1/evaluate/flags"), {
            context: { targetingKey: "u" },
          })
        ).status,
      ).toBe(404);
    }
    {
      mock.clearAllMocks();
      const flag = makeFlag();
      sdkApp([flag]);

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

      // No targeting key buckets the empty key.
      const anonymous = await sdk(withKey("/ofrep/v1/evaluate/flags/checkout"), {
        context: {},
      });
      expect(await anonymous.json()).toMatchObject({
        variant: evaluateFlag(flag, "", new Set([audience])).variantKey,
      });

      const missing = await sdk(withKey("/ofrep/v1/evaluate/flags/missing"), {});
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({
        key: "missing",
        errorCode: "FLAG_NOT_FOUND",
      });
    }
  });
});

describe("flag tracking", () => {
  it("records the conversion under the user's current bucket, with its exposure", async () => {
    const flag = makeFlag();
    const { push } = sdkApp([flag]);

    const response = await sdk(withKey("/api/benemetrics/flags/track"), {
      flagKey: "checkout",
      userId: "ghost",
      metric: "conversion",
    });
    expect(response.status).toBe(200);
    const { variantKey } = evaluateFlag(flag, "ghost", new Set([audience]));
    expect(await response.json()).toEqual({ flagKey: "checkout", variantKey });
    const exposure = { projectId, flagId: flag.id, measurementVersion: flag.measurementVersion, userId: "ghost", variantKey };
    expect(push.mock.calls).toEqual([
      [TOPICS.FLAG_EXPOSURES, exposure],
      [
        TOPICS.FLAG_METRICS,
        { ...exposure, metricName: "conversion", value: 1 },
      ],
    ] as never);
  });

  it("answers an unknown flag with 404 and an inactive one with 400, and keeps results off the SDK surface", async () => {
    {
      const { push } = sdkApp([makeFlag({ key: "paused", status: "paused" })]);
      const body = { userId: "u", metric: "conversion" };

      expect(
        (
          await sdk(withKey("/api/benemetrics/flags/track"), {
            ...body,
            flagKey: "checkout",
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await sdk(withKey("/api/benemetrics/flags/track"), {
            ...body,
            flagKey: "paused",
          })
        ).status,
      ).toBe(400);
      expect(push).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      for (const path of ["results", "users", "user/u"])
        expect(
          (
            await api.handle(
              new Request(`http://unit/api/benemetrics/flags/f/${path}`),
            )
          ).status,
        ).toBe(404);
    }
  });
});

describe("flag results and promote", () => {
  const flagPath = (flag: FeatureFlagRow) =>
    `/api/projects/${projectId}/feature-flags/${flag.id}`;
  function admin(flag: FeatureFlagRow) {
    signIn();
    spyOn(scopeDAO, "check").mockResolvedValue({ writable: true });
    spyOn(featureFlagDAO, "findById").mockResolvedValue(flag);
    spyOn(featureFlagDAO, "servingConfig").mockResolvedValue({
      flags: [flag],
      segments: [],
      etag: '"v2"',
    });
    return spyOn(nats, "publish").mockReturnValue(undefined as never);
  }
  const significant = (flag: FeatureFlagRow) =>
    spyOn(flagStats, "computeResults").mockResolvedValue({
      featureFlagId: flag.id,
      primaryMetric: "conversion",
      variants: [
        { key: "control", isSignificant: false },
        { key: "treatment", isSignificant: true },
      ],
      recommendation: { winner: "treatment" },
    } as never);

  it("serves a flag's results, and the winners of the flags asked, on the admin surface", async () => {
    signIn();
    spyOn(scopeDAO, "check").mockResolvedValue({ writable: false });
    const flag = makeFlag();
    const find = spyOn(featureFlagDAO, "findById").mockResolvedValue(flag);
    const results = significant(flag);

    const response = await call("GET", `${flagPath(flag)}/results`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ featureFlagId: flag.id });
    expect(find).toHaveBeenCalledWith(flag.id, projectId);
    expect(results).toHaveBeenCalledWith(flag);

    // The winners read only the project's flags among those asked.
    const other = crypto.randomUUID();
    const findByIds = spyOn(featureFlagDAO, "findByIds").mockResolvedValue([
      flag,
    ]);
    const winners = spyOn(flagStats, "computeWinners").mockResolvedValue({
      [flag.id]: "treatment",
    });
    const answered = await call(
      "GET",
      `/api/projects/${projectId}/feature-flags/winners?ids=${flag.id}&ids=${other}`,
    );
    expect(await answered.json()).toEqual({ [flag.id]: "treatment" });
    expect(findByIds).toHaveBeenCalledWith([flag.id, other], projectId);
    expect(winners).toHaveBeenCalledWith([flag]);
  });

  it("refuses a malformed winner id list or more than 50 ids, and an unknown, insignificant or non-string winner (400)", async () => {
    {
      signIn();
      spyOn(scopeDAO, "check").mockResolvedValue({ writable: false });
      const findByIds = spyOn(featureFlagDAO, "findByIds");
      const uuid = crypto.randomUUID();
      for (const ids of [
        "nope",
        Array.from({ length: 51 }, () => uuid).join("&ids="),
      ])
        expect(
          (
            await call(
              "GET",
              `/api/projects/${projectId}/feature-flags/winners?ids=${ids}`,
            )
          ).status,
        ).toBe(400);
      expect(findByIds).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      const flag = makeFlag();
      admin(flag);
      significant(flag);
      const update = spyOn(featureFlagDAO, "updateMerged");

      for (const body of [{ key: "nope" }, { key: "control" }, { key: 1 }])
        expect(
          (await call("POST", `${flagPath(flag)}/promote`, body)).status,
        ).toBe(400);
      expect(update).not.toHaveBeenCalled();
    }
  });

  it("retires every arm and serves the winner's value, preserving JSON strings, and refuses to promote when the flag changed after its results were read", async () => {
    {
      const flag = makeFlag();
      const publish = admin(flag);
      significant(flag);
      spyOn(featureFlagDAO, "updateMerged").mockImplementation((async (
        _id: string,
        _projectId: string,
        build: (row: FeatureFlagRow) => object,
      ) => ({ ...flag, ...build(flag) })) as never);

      for (const body of [{ key: "treatment" }, undefined]) {
        const response = await call("POST", `${flagPath(flag)}/promote`, body);
        expect(response.status).toBe(200);
        const promoted = (await response.json()) as FeatureFlagRow;
        expect(promoted.variants.map(({ weight }) => weight)).toEqual([0, 0]);
        expect(promoted.value).toBe("treatment");
      }
      // The project's SDKs refetch, told the ETag the cache now serves.
      expect(publish).toHaveBeenCalledWith(
        `${TOPICS.FLAGS_CHANGED}.${projectId}`,
        '"v2"',
      );
    }
    {
      mock.clearAllMocks();
      const flag = makeFlag({ type: "json", value: '"control"', variants: arms.map((arm) => ({ ...arm, value: arm.key === "treatment" ? "true" : "control" })) });
      admin(flag);
      significant(flag);
      spyOn(featureFlagDAO, "updateMerged").mockImplementation((async (
        _id: string, _projectId: string, build: (row: FeatureFlagRow) => object,
      ) => ({ ...flag, ...build(flag) })) as never);
      const response = await call("POST", `${flagPath(flag)}/promote`, { key: "treatment" });
      expect(response.status).toBe(200);
      const promoted = await response.json() as FeatureFlagRow;
      expect(JSON.parse(promoted.value)).toBe("true");
      expect(evaluateFlag(promoted, "user", new Set()).value).toBe("true");
    }
    {
      mock.clearAllMocks();
      const flag = makeFlag();
      admin(flag);
      significant(flag);
      spyOn(featureFlagDAO, "updateMerged").mockImplementation((async (
        _id: string, _projectId: string, build: (row: FeatureFlagRow) => object,
      ) => ({ ...flag, ...build({ ...flag, updatedAt: "2026-12-10T00:00:00.000Z", variants: flag.variants.map((v) => v.key === "treatment" ? { ...v, value: "different" } : v) }) })) as never);
      expect((await call("POST", `${flagPath(flag)}/promote`, { key: "treatment" })).status).toBe(409);
    }
  });
});
