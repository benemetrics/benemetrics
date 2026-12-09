/**
 * API/unit Test: OFREP evaluation semantics.
 *
 * Covers the branches of `backend/domain/flag-evaluation.ts`: every
 * targeting operator, attribute resolution, weighted fallbacks, segment
 * matching, OFREP auth, conditional GET (304/ETag), the SSE keepalive and
 * conversion tracking for evaluated and unevaluated users.
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { projectDAO } from "db/dao/projects";
import { featureFlagDAO, type FeatureFlagRow } from "db/dao/feature-flags";
import {
  evaluateFlag,
  isSegmentMatch,
  matchedSegmentIds,
} from "../domain/flag-evaluation";
import {
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  type TestApp,
  makeApiRequest,
  uniq,
  waitFor,
} from "./test-helpers";
const admin = makeApiRequest(() => TEST_ORIGIN);

let sharedApp: Promise<TestApp> | null = null;
function testApp(): Promise<TestApp> {
  sharedApp ??= startTestApp();
  return sharedApp;
}

// Straight from the database: these tests add segments between evaluations.
async function projectSegments(projectId: string) {
  return (await featureFlagDAO.servingConfig(projectId))!.segments;
}

function makeFlag(overrides: Partial<FeatureFlagRow> = {}): FeatureFlagRow {
  return {
    id: crypto.randomUUID(),
    key: `eval-${uniq()}`,
    description: "",
    type: "boolean",
    value: "false",
    variants: [
      { key: "control", name: "Control", value: false, weight: 100 },
      { key: "treatment", name: "Treatment", value: true, weight: 0 },
    ],
    segments: [],
    status: "active",
    projectId: crypto.randomUUID(),
    primaryMetric: "conversion",
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("Targeting operators", () => {
  const cases: Array<{
    operator: string;
    userValue: unknown;
    ruleValue: unknown;
    match: boolean;
  }> = [
    { operator: "equals", userValue: "a", ruleValue: "a", match: true },
    { operator: "equals", userValue: "a", ruleValue: "b", match: false },
    { operator: "not_equals", userValue: "a", ruleValue: "b", match: true },
    { operator: "not_equals", userValue: "a", ruleValue: "a", match: false },
    // Cross-type equality: rule text coerces booleans and numbers, so UI
    // strings still match typed SDK context values.
    { operator: "equals", userValue: true, ruleValue: "true", match: true },
    { operator: "equals", userValue: "true", ruleValue: true, match: true },
    { operator: "equals", userValue: 42, ruleValue: "42", match: true },
    { operator: "equals", userValue: "007", ruleValue: 7, match: false },
    {
      operator: "not_equals",
      userValue: true,
      ruleValue: "true",
      match: false,
    },
    { operator: "contains", userValue: "hello", ruleValue: "ell", match: true },
    {
      operator: "contains",
      userValue: "hello",
      ruleValue: "zzz",
      match: false,
    },
    {
      operator: "not_contains",
      userValue: "hello",
      ruleValue: "zzz",
      match: true,
    },
    {
      operator: "not_contains",
      userValue: "hello",
      ruleValue: "ell",
      match: false,
    },
    {
      operator: "starts_with",
      userValue: "hello",
      ruleValue: "he",
      match: true,
    },
    {
      operator: "starts_with",
      userValue: "hello",
      ruleValue: "lo",
      match: false,
    },
    { operator: "ends_with", userValue: "hello", ruleValue: "lo", match: true },
    {
      operator: "ends_with",
      userValue: "hello",
      ruleValue: "he",
      match: false,
    },
    { operator: "in", userValue: "a", ruleValue: ["a", "b"], match: true },
    { operator: "in", userValue: "c", ruleValue: ["a", "b"], match: false },
    { operator: "not_in", userValue: "c", ruleValue: ["a", "b"], match: true },
    { operator: "not_in", userValue: "a", ruleValue: ["a", "b"], match: false },
    { operator: "in", userValue: true, ruleValue: ["true", "x"], match: true },
    { operator: "in", userValue: "007", ruleValue: [7], match: false },
    {
      operator: "greater_than",
      userValue: 10,
      ruleValue: 5,
      match: true,
    },
    {
      operator: "greater_than",
      userValue: 5,
      ruleValue: 10,
      match: false,
    },
    { operator: "less_than", userValue: 5, ruleValue: 10, match: true },
    { operator: "less_than", userValue: 10, ruleValue: 5, match: false },
    {
      operator: "greater_than_or_equal",
      userValue: 10,
      ruleValue: 10,
      match: true,
    },
    {
      operator: "greater_than_or_equal",
      userValue: 9,
      ruleValue: 10,
      match: false,
    },
    {
      operator: "less_than_or_equal",
      userValue: 10,
      ruleValue: 10,
      match: true,
    },
    {
      operator: "less_than_or_equal",
      userValue: 11,
      ruleValue: 10,
      match: false,
    },
  ];

  for (const entry of cases) {
    it(`${entry.operator}: ${JSON.stringify(entry.userValue)} vs ${JSON.stringify(entry.ruleValue)}`, async () => {
      // Rules live on groups: a group contains the users matching its rules.
      const matched = isSegmentMatch(
        [
          {
            attribute: "user.attr",
            operator: entry.operator,
            value: entry.ruleValue,
          },
        ],
        "user-1",
        { attr: entry.userValue },
      );
      expect(matched).toBe(entry.match);
    });
  }

  it("treats a missing attribute and an unknown operator as no match", async () => {
    expect(
      isSegmentMatch(
        [{ attribute: "user.missing", operator: "equals", value: "x" }],
        "u",
      ),
    ).toBe(false);

    expect(
      isSegmentMatch(
        [{ attribute: "user.attr", operator: "between", value: "x" }],
        "u",
        { attr: "x" },
      ),
    ).toBe(false);
  });

  it("resolves an unprefixed attribute from the context", async () => {
    expect(
      isSegmentMatch(
        [{ attribute: "country", operator: "equals", value: "US" }],
        "u",
        { country: "US" },
      ),
    ).toBe(true);
  });

  it("maps user.id to the targeting key", async () => {
    expect(
      isSegmentMatch(
        [{ attribute: "user.id", operator: "equals", value: "target-user" }],
        "target-user",
      ),
    ).toBe(true);
  });
});

describe("Weighted and disabled fallbacks", () => {
  it("falls back to the flag default when there are no variants", async () => {
    const result = await evaluateFlag(
      makeFlag({ variants: [], segments: ["g1"] }),
      "u",
      new Set(["g1"]),
    );
    expect(result).toMatchObject({
      variantKey: "default",
      value: false,
      reason: "SPLIT",
    });
  });

  it("serves the flag default when no weight matches", async () => {
    const result = await evaluateFlag(
      makeFlag({
        variants: [{ key: "only", name: "Only", value: "x", weight: 0 }],
        segments: ["g1"],
      }),
      "u",
      new Set(["g1"]),
    );
    expect(result).toMatchObject({
      variantKey: "default",
      value: false,
      reason: "SPLIT",
    });
  });

  it("serves the full-weight variant to every key in the audience", async () => {
    const flag = makeFlag({
      variants: [{ key: "only", name: "Only", value: "x", weight: 100 }],
      segments: ["g1"],
    });
    for (const key of ["a", "b", "c"]) {
      const result = await evaluateFlag(flag, key, new Set(["g1"]));
      expect(result).toMatchObject({
        variantKey: "only",
        reason: "SPLIT",
      });
    }
  });

  it("serves the flag default for the unweighted remainder", async () => {
    const flag = makeFlag({
      variants: [
        { key: "control", name: "Control", value: false, weight: 50 },
        { key: "treatment", name: "Treatment", value: true, weight: 30 },
      ],
      segments: ["g1"],
    });
    const seen = new Set<string>();
    for (let i = 0; i < 40; i += 1) {
      const result = await evaluateFlag(
        flag,
        `remainder-user-${i}`,
        new Set(["g1"]),
      );
      expect(result.reason).toBe("SPLIT");
      expect(["treatment", "control", "default"]).toContain(result.variantKey);
      if (result.variantKey === "default") expect(result.value).toBe(false);
      seen.add(result.variantKey);
    }
    // 50% control / 30% treatment / 20% remainder: the remainder resolves
    // to the system default, not to any variant.
    expect(seen.has("treatment")).toBe(true);
    expect(seen.has("default")).toBe(true);
  });

  it("resolves sub-1% decimal arms on permille buckets", async () => {
    const flag = makeFlag({
      variants: [{ key: "tiny", name: "Tiny", value: true, weight: 0.4 }],
      segments: ["g1"],
    });
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i += 1) {
      const result = await evaluateFlag(
        flag,
        `tiny-user-${i}`,
        new Set(["g1"]),
      );
      expect(result.reason).toBe("SPLIT");
      seen.add(result.variantKey);
    }
    // 0.4% serves ~4 in 1000: on %100 buckets this arm could never serve.
    expect(seen.has("tiny")).toBe(true);
    expect(seen.has("default")).toBe(true);
  });

  it("serves nobody when no group is attached", async () => {
    const result = await evaluateFlag(
      makeFlag({ segments: [] }),
      "u",
      new Set(),
    );
    expect(result.reason).toBe("DEFAULT");
    expect(result.variantKey).toBe("default");
    expect(result.value).toBe(false);
  });
});

describe("Segments", () => {
  it("gates the audience on segment membership", async () => {
    const project = await projectDAO.create({ name: `seg-${uniq()}` });
    const matching = await segmentDAO.create({
      projectId: project.id,
      name: `pro-${uniq()}`,
      description: "",
      rules: [{ attribute: "user.plan", operator: "equals", value: "pro" }],
    });

    const flag = makeFlag({
      projectId: project.id,
      segments: [matching.id],
      variants: [
        { key: "control", name: "Control", value: false, weight: 0 },
        { key: "treatment", name: "Treatment", value: true, weight: 100 },
      ],
    });
    const hit = await evaluateFlag(
      flag,
      "u",
      matchedSegmentIds(await projectSegments(project.id), "u", {
        plan: "pro",
      }),
    );
    expect(hit.reason).toBe("SPLIT");
    expect(hit.variantKey).toBe("treatment");

    // Outside every configured segment -> default/off.
    const miss = await evaluateFlag(
      flag,
      "u",
      matchedSegmentIds(await projectSegments(project.id), "u", {
        plan: "free",
      }),
    );
    expect(miss.reason).toBe("DEFAULT");
    expect(miss.variantKey).toBe("default");
    expect(miss.value).toBe(false);

    // A missing segment id is skipped, so the audience is empty.
    const missing = await evaluateFlag(
      makeFlag({ projectId: project.id, segments: [crypto.randomUUID()] }),
      "u",
      matchedSegmentIds(await projectSegments(project.id), "u"),
    );
    expect(missing.reason).toBe("DEFAULT");
    expect(missing.variantKey).toBe("default");

    // A segment from another project never applies.
    const other = await projectDAO.create({ name: `seg-other-${uniq()}` });
    const foreign = await segmentDAO.create({
      projectId: other.id,
      name: `foreign-${uniq()}`,
      description: "",
      rules: [{ attribute: "user.plan", operator: "equals", value: "pro" }],
    });
    const foreignFlag = makeFlag({
      projectId: project.id,
      segments: [foreign.id],
    });
    const foreignResult = await evaluateFlag(
      foreignFlag,
      "u",
      matchedSegmentIds(await projectSegments(project.id), "u", {
        plan: "pro",
      }),
    );
    expect(foreignResult.reason).toBe("DEFAULT");
    expect(foreignResult.variantKey).toBe("default");

    // An empty rule set is the all-users segment.
    const empty = await segmentDAO.create({
      projectId: project.id,
      name: `all-${uniq()}`,
      description: "",
      rules: [],
    });
    const emptyResult = await evaluateFlag(
      makeFlag({
        projectId: project.id,
        segments: [empty.id],
        variants: [
          { key: "control", name: "Control", value: false, weight: 0 },
          { key: "treatment", name: "Treatment", value: true, weight: 100 },
        ],
      }),
      "u",
      matchedSegmentIds(await projectSegments(project.id), "u"),
    );
    expect(emptyResult.reason).toBe("SPLIT");
    expect(emptyResult.variantKey).toBe("treatment");
  });

  it("matches every project segment, beyond one list page", async () => {
    const project = await projectDAO.create({ name: `many-${uniq()}` });
    for (let i = 0; i < 25; i += 1) {
      await segmentDAO.create({
        projectId: project.id,
        name: `many-${i}-${uniq()}`,
        rules: [],
      });
    }
    expect(matchedSegmentIds(await projectSegments(project.id), "u").size).toBe(
      25,
    );
  });

  it("matches any condition when the group uses match any", async () => {
    const rules = [
      { attribute: "user.plan", operator: "equals", value: "pro" },
      { attribute: "user.plan", operator: "equals", value: "beta" },
    ];
    expect(isSegmentMatch(rules, "u", { plan: "beta" }, "any")).toBe(true);
    expect(isSegmentMatch(rules, "u", { plan: "free" }, "any")).toBe(false);
    expect(isSegmentMatch(rules, "u", { plan: "beta" })).toBe(false);
    // Empty rules match everyone in either mode.
    expect(isSegmentMatch([], "u", undefined, "any")).toBe(true);
  });

  it("gates evaluation on any-match groups end to end", async () => {
    const project = await projectDAO.create({ name: `anymode-${uniq()}` });
    const anyGroup = await segmentDAO.create({
      projectId: project.id,
      name: `any-${uniq()}`,
      description: "",
      match: "any",
      rules: [
        { attribute: "user.plan", operator: "equals", value: "pro" },
        { attribute: "user.plan", operator: "equals", value: "beta" },
      ],
    });
    const flag = makeFlag({
      projectId: project.id,
      segments: [anyGroup.id],
      variants: [
        { key: "control", name: "Control", value: false, weight: 0 },
        { key: "treatment", name: "Treatment", value: true, weight: 100 },
      ],
    });
    const hit = await evaluateFlag(
      flag,
      "u",
      matchedSegmentIds(await projectSegments(project.id), "u", {
        plan: "beta",
      }),
    );
    expect(hit.reason).toBe("SPLIT");
    expect(hit.variantKey).toBe("treatment");

    const miss = await evaluateFlag(
      flag,
      "u",
      matchedSegmentIds(await projectSegments(project.id), "u", {
        plan: "free",
      }),
    );
    expect(miss.reason).toBe("DEFAULT");
    expect(miss.variantKey).toBe("default");
  });
});

describe("OFREP auth", () => {
  it("accepts the key in X-Sentry-Auth", async () => {
    const app = await testApp();
    const response = await fetch(`${TEST_ORIGIN}/ofrep/v1/evaluate/flags`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sentry-Auth": `Sentry sentry_key=${app.publicKey}`,
      },
      body: JSON.stringify({ context: { targetingKey: "auth-user" } }),
    });
    expect(response.status).toBe(200);
  });

  it("rejects the key in X-API-Key or Bearer", async () => {
    const app = await testApp();
    for (const [name, value] of [
      ["X-API-Key", app.publicKey],
      ["Authorization", `Bearer ${app.publicKey}`],
    ]) {
      const response = await fetch(`${TEST_ORIGIN}/ofrep/v1/evaluate/flags`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [name!]: value! },
        body: JSON.stringify({ context: { targetingKey: "auth-user" } }),
      });
      expect(response.status).toBe(401);
    }
  });
});

describe("Conditional evaluation (304)", () => {
  it("answers 304 for a matching ETag", async () => {
    const app = await testApp();
    const created = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags`,
      {
        projectId: app.projectId,
        key: `bulk-304-${uniq()}`,
        type: "boolean",
        value: false,
      },
    );
    expect(created.status).toBe(200);
    const flag = (await created.json()) as { id: string };
    await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags/${flag.id}/status`,
      {
        status: "active",
      },
    );

    const url = new URL(`${TEST_ORIGIN}/ofrep/v1/evaluate/flags`);
    url.searchParams.set("sentry_key", app.publicKey);
    const first = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context: { targetingKey: "etag-user" } }),
    });
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(first.headers.get("last-modified")).toBeNull();

    for (const header of [etag!, `W/${etag!}`]) {
      const cached = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "If-None-Match": header,
        },
        body: JSON.stringify({ context: { targetingKey: "etag-user" } }),
      });
      expect(cached.status).toBe(304);
      expect(await cached.text()).toBe("");
    }

    const byEtag = new URL(url);
    byEtag.searchParams.set("flagConfigEtag", etag!);
    const cachedByEtag = await fetch(byEtag, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context: { targetingKey: "etag-user" } }),
    });
    expect(cachedByEtag.status).toBe(304);
  });

  it("moves the ETag when a targeted segment is deleted", async () => {
    const app = await testApp();
    const segmentResponse = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags/segments`,
      {
        projectId: app.projectId,
        name: `seg-etag-${uniq()}`,
        rules: [{ attribute: "user.plan", operator: "equals", value: "pro" }],
      },
    );
    expect(segmentResponse.status).toBe(200);
    const segment = (await segmentResponse.json()) as { id: string };

    const created = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags`,
      {
        projectId: app.projectId,
        key: `seg-etag-${uniq()}`,
        type: "boolean",
        value: false,
        segments: [segment.id],
      },
    );
    expect(created.status).toBe(200);
    const flag = (await created.json()) as { id: string };
    await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags/${flag.id}/status`,
      {
        status: "active",
      },
    );

    const url = new URL(`${TEST_ORIGIN}/ofrep/v1/evaluate/flags`);
    url.searchParams.set("sentry_key", app.publicKey);
    const first = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context: { targetingKey: "seg-etag-user" } }),
    });
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const removed = await admin(
      "DELETE",
      `/api/projects/${app.projectId}/feature-flags/segments/${segment.id}`,
    );
    expect(removed.status).toBe(200);

    const after = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "If-None-Match": etag!,
      },
      body: JSON.stringify({ context: { targetingKey: "seg-etag-user" } }),
    });
    expect(after.status).toBe(200);
    expect(after.headers.get("etag")).not.toBe(etag);
  });
});

describe("SSE keepalive", () => {
  it("emits a PING event when the heartbeat fires", async () => {
    const app = await testApp();
    const response = await fetch(
      `${TEST_ORIGIN}/ofrep/v1/events?sentry_key=${encodeURIComponent(app.publicKey)}`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += typeof value === "string" ? value : decoder.decode(value);
        if (buffer.includes('"type":"ping"')) break;
      }
    } finally {
      await reader.cancel();
    }

    expect(buffer).toContain('"type":"ping"');
  }, 30000);
});

describe("Flag metric tracking", () => {
  let app: TestApp;

  async function createActiveFlag(suffix: string): Promise<{
    id: string;
    key: string;
  }> {
    const created = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags`,
      {
        projectId: app.projectId,
        key: `track-${suffix}-${uniq()}`,
        type: "string",
        value: "control",
        primaryMetric: "conversion",
        variants: [
          { key: "control", name: "Control", value: "control", weight: 50 },
          {
            key: "treatment",
            name: "Treatment",
            value: "treatment",
            weight: 50,
          },
        ],
      },
    );
    expect(created.status).toBe(200);
    const flag = (await created.json()) as { id: string; key: string };

    const activated = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags/${flag.id}/status`,
      { status: "active" },
    );
    expect(activated.status).toBe(200);
    return flag;
  }

  function evaluate(flagKey: string, userId: string): Promise<Response> {
    return fetch(
      `${TEST_ORIGIN}/ofrep/v1/evaluate/flags/${flagKey}?sentry_key=${encodeURIComponent(app.publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: { targetingKey: userId } }),
      },
    );
  }

  function track(
    flagKey: string,
    userId: string,
    metric: string,
    value?: number,
  ): Promise<Response> {
    return fetch(
      `${TEST_ORIGIN}/api/benemetrics/flags/track?sentry_key=${encodeURIComponent(app.publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ flagKey, userId, metric, value }),
      },
    );
  }

  // Conversions reach ClickHouse through NATS, so the stats catch up a
  // moment after /track: poll the flag's results until `settled` holds.
  type Results = {
    featureFlagId: string;
    primaryMetric: string;
    variants: Array<{ key: string; conversions: number }>;
  };
  async function settledResults(
    flagId: string,
    settled: (results: Results | undefined) => boolean,
  ): Promise<Results> {
    return (await waitFor(async () => {
      const batch = await admin(
        "GET",
        `/api/projects/${app.projectId}/feature-flags/results`,
      );
      expect(batch.status).toBe(200);
      return ((await batch.json()) as Record<string, Results>)[flagId];
    }, settled))!;
  }

  beforeAll(async () => {
    app = await testApp();
  });

  it("records a metric for an evaluated user and surfaces it in results", async () => {
    const flag = await createActiveFlag("metric");
    const userId = `user-metric-${uniq()}`;

    expect((await evaluate(flag.key, userId)).status).toBe(200);

    const tracked = await track(flag.key, userId, "conversion", 1);
    expect(tracked.status).toBe(200);

    const body = await settledResults(
      flag.id,
      (results) =>
        results?.variants.some((variant) => variant.conversions > 0) ?? false,
    );
    expect(body.featureFlagId).toBe(flag.id);
    expect(body.primaryMetric).toBe("conversion");
    expect(
      body.variants.reduce((sum, variant) => sum + variant.conversions, 0),
    ).toBe(1);
  });

  it("records a conversion for an unevaluated user via deterministic fallback", async () => {
    const flag = await createActiveFlag("unevaluated");
    const userId = `ghost-${uniq()}`;
    // Unevaluated users have no exposure row, so tracking recomputes the
    // variant deterministically and logs the exposure with the conversion.
    const response = await track(flag.key, userId, "conversion");
    expect(response.status).toBe(200);
    const tracked = (await response.json()) as { variantKey: string };
    expect(tracked.variantKey).toBe("default");
    const results = await settledResults(
      flag.id,
      (results) =>
        results?.variants.some((variant) => variant.conversions > 0) ?? false,
    );
    expect(
      results.variants.find((variant) => variant.key === "default")
        ?.conversions,
    ).toBe(1);
  });
});
