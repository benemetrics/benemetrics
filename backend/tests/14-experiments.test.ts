/**
 * API Test: flag measurement / A/B testing
 *
 * Tests deterministic bucketing, eligibility targeting, metric tracking,
 * statistical results, and the SSE push stream. Every active flag is
 * measured; the variant weights are the test.
 * Runs in-process through app.handle (no listener, no port).
 */

import { describe, it, expect, spyOn } from "bun:test";
import { nats } from "../nats";
import { projectDAO } from "db/dao/projects";
import { featureFlagDAO } from "db/dao/feature-flags";
import {
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  type TestApp,
  makeApiRequest,
  waitFor,
} from "./test-helpers";
const adminRequest = makeApiRequest(() => TEST_ORIGIN);
const baseUrl = TEST_ORIGIN;

interface FeatureFlag {
  id: string;
  key: string;
  value: any;
  status: string;
  variants: Array<{ key: string; name: string; value: any; weight: number }>;
  primaryMetric: string;
}

interface FlagEvaluation {
  key: string;
  value: unknown;
  reason: string;
  variant: string;
  metadata?: Record<string, string | number | boolean>;
  errorCode?: string;
  errorDetails?: string;
}

// The flags belong to a project; the SDK surface resolves them in the
// app's project, so the tests share one app.
let testApp: Promise<TestApp> | null = null;
async function benemetricsApp(): Promise<TestApp> {
  testApp ??= startTestApp();
  return testApp;
}
async function flagProjectId(): Promise<string> {
  return (await benemetricsApp()).projectId;
}

async function evaluateFlags(
  context: Record<string, unknown>,
): Promise<Response> {
  const app = await benemetricsApp();
  const url = new URL(`${baseUrl}/ofrep/v1/evaluate/flags`);
  url.searchParams.set("sentry_key", app.publicKey);
  return await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context }),
  });
}

async function evaluateUser(
  flagKey: string,
  userId: string,
  context: Record<string, unknown> = {},
): Promise<FlagEvaluation> {
  const res = await evaluateFlags({ targetingKey: userId, ...context });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { flags: FlagEvaluation[] };
  const evaluation = data.flags.find((entry) => entry.key === flagKey);
  expect(evaluation).toBeDefined();
  return evaluation!;
}

async function flagResults(flagId: string): Promise<any> {
  const res = await adminRequest(
    "GET",
    `/api/projects/${await flagProjectId()}/feature-flags/${flagId}/results`,
  );
  expect(res.status).toBe(200);
  return await res.json();
}

// Exposures and conversions reach ClickHouse through NATS, so the stats
// catch up a moment after the requests: wait until a flag's totals settle.
async function settledResults(
  flagId: string,
  participants: number,
  conversions: number,
): Promise<any> {
  const total = (results: any, field: string) =>
    (results?.variants ?? []).reduce(
      (sum: number, variant: any) => sum + variant[field],
      0,
    );
  return await waitFor(
    () => flagResults(flagId),
    (results) =>
      total(results, "participants") === participants &&
      total(results, "conversions") === conversions,
  );
}

async function trackRequest(body: unknown): Promise<Response> {
  const app = await benemetricsApp();
  const url = new URL(`${baseUrl}/api/benemetrics/flags/track`);
  url.searchParams.set("sentry_key", app.publicKey);
  return await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function createActiveFlag(
  suffix: string,
  segments: string[] = [],
): Promise<FeatureFlag> {
  const projectId = await flagProjectId();
  let audience = segments;
  if (audience.length === 0) {
    // No groups means nobody: attach an explicit everyone group for open tests.
    const everyone = await adminRequest(
      "POST",
      `/api/projects/${await flagProjectId()}/feature-flags/segments`,
      {
        projectId,
        name: `Everyone ${suffix}`,
        rules: [],
      },
    );
    expect(everyone.status).toBe(200);
    audience = [((await everyone.json()) as { id: string }).id];
  }
  const res = await adminRequest(
    "POST",
    `/api/projects/${await flagProjectId()}/feature-flags`,
    {
      projectId,
      key: `flag-${suffix}`,
      type: "string",
      value: "control",
      primaryMetric: "conversion",
      variants: [
        { key: "control", name: "Control", value: "control", weight: 50 },
        { key: "treatment", name: "Treatment", value: "treatment", weight: 50 },
      ],
      segments: audience,
    },
  );
  expect(res.status).toBe(200);
  const flag = (await res.json()) as FeatureFlag;
  const activated = await adminRequest(
    "POST",
    `/api/projects/${await flagProjectId()}/feature-flags/${flag.id}/status`,
    { status: "active" },
  );
  expect(activated.status).toBe(200);
  return { ...flag, status: "active" };
}

describe("Flag measurement / A/B testing", () => {
  it("creates an active flag with weighted variants", async () => {
    const flag = await createActiveFlag(`create-${Date.now()}`);

    const listed = (await (
      await adminRequest(
        "GET",
        `/api/projects/${await flagProjectId()}/feature-flags?status=active&limit=100`,
      )
    ).json()) as FeatureFlag[];
    const stored = listed.find((entry) => entry.id === flag.id)!;
    expect(stored.primaryMetric).toBe("conversion");
    expect(
      stored.variants.map((variant) => [variant.key, variant.weight]),
    ).toEqual([
      ["control", 50],
      ["treatment", 50],
    ]);
  });

  it("buckets a user to one variant across concurrent evaluations", async () => {
    const flag = await createActiveFlag(`race-${Date.now()}`);
    const userId = `race-user-${Date.now()}`;

    // Concurrent evaluations of the same user must all succeed (bucketing
    // is a pure function of flag plus user) and agree on a single variant.
    const evaluations = await Promise.all(
      Array.from({ length: 5 }, () => evaluateUser(flag.key, userId)),
    );

    const variantKeys = new Set(
      evaluations.map((evaluation) => evaluation.variant),
    );
    expect(variantKeys.size).toBe(1);
  });

  it("distributes different users across variants", async () => {
    const flag = await createActiveFlag(`dist-${Date.now()}`);

    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const evaluation = await evaluateUser(flag.key, `dist-user-${i}`);
      seen.add(evaluation.variant);
    }
    expect(seen.has("control")).toBe(true);
    expect(seen.has("treatment")).toBe(true);
    // 50 sequential evaluations over HTTP.
  }, 60000);

  it("gates audience via groups: members split, outsiders get default", async () => {
    const segmentRes = await adminRequest(
      "POST",
      `/api/projects/${await flagProjectId()}/feature-flags/segments`,
      {
        projectId: await flagProjectId(),
        name: `Chrome ${Date.now()}`,
        rules: [
          { attribute: "context.browser", operator: "equals", value: "chrome" },
        ],
      },
    );
    expect(segmentRes.status).toBe(200);
    const segment = (await segmentRes.json()) as { id: string };
    const flag = await createActiveFlag(`eligibility-${Date.now()}`, [
      segment.id,
    ]);

    const chromeUser = await evaluateUser(flag.key, "chrome-user", {
      browser: "chrome",
    });
    expect(["control", "treatment"]).toContain(chromeUser.variant);
    expect(chromeUser.reason).toBe("SPLIT");

    const firefoxUser = await evaluateUser(flag.key, "firefox-user", {
      browser: "firefox",
    });
    expect(firefoxUser.variant).toBe("default");
    expect(firefoxUser.reason).toBe("DEFAULT");
  });

  it("computes significant results from tracked metrics", async () => {
    const flag = await createActiveFlag(`results-${Date.now()}`);

    const evaluations: Array<{ userId: string; variant: string }> = [];
    for (let i = 0; i < 200; i++) {
      const evaluation = await evaluateUser(flag.key, `results-user-${i}`);
      evaluations.push({
        userId: `results-user-${i}`,
        variant: evaluation.variant,
      });
    }

    let tracked = 0;
    for (const [i, evaluation] of evaluations.entries()) {
      const { userId, variant } = evaluation;
      const converts = variant === "treatment" ? true : i % 5 === 0;
      if (converts) {
        tracked += 1;
        const res = await trackRequest({
          flagKey: flag.key,
          userId,
          metric: "conversion",
          value: 1,
        });
        expect(res.status).toBe(200);
      }
    }

    const results = await settledResults(flag.id, 200, tracked);

    expect(results.featureFlagId).toBe(flag.id);
    expect(results.primaryMetric).toBe("conversion");

    const byKey = new Map<string, any>(
      results.variants.map((v: any) => [v.key, v]),
    );
    const control = byKey.get("control");
    const treatment = byKey.get("treatment");

    expect(control.participants).toBeGreaterThan(0);
    expect(treatment.participants).toBeGreaterThan(0);
    expect(control.participants + treatment.participants).toBe(200);
    expect(control.conversionRate).toBeGreaterThan(0.02);
    expect(control.conversionRate).toBeLessThan(0.4);
    expect(treatment.conversionRate).toBe(1);
    expect(treatment.conversionRate).toBeGreaterThan(control.conversionRate);
    expect(treatment.isSignificant).toBe(true);
    expect(treatment.pValue).toBeLessThan(0.05);
    expect(treatment.relativeImprovement).toBeGreaterThan(0);
    expect(treatment.confidenceInterval).toHaveLength(2);

    expect(results.recommendation.winner).toBe("treatment");
    expect(results.recommendation.action).toBe("implement");
    const otherProject = await projectDAO.create({
      name: `other-${Date.now()}`,
    });
    const otherFlag = await featureFlagDAO.create({
      projectId: otherProject.id,
      key: "other",
      type: "boolean",
    });
    expect(
      (
        await featureFlagDAO.findByIds(
          [flag.id, otherFlag.id],
          await flagProjectId(),
        )
      ).map((row) => row.id),
    ).toEqual([flag.id]);
    const winners = await adminRequest(
      "GET",
      `/api/projects/${await flagProjectId()}/feature-flags/winners?ids=${flag.id}%7C${otherFlag.id}`,
    );
    const winnerBody = await winners.json();
    expect({ status: winners.status, body: winnerBody }).toEqual({
      status: 200,
      body: { [flag.id]: results.recommendation.winner },
    });
    // 200 sequential evaluations plus ~120 tracked conversions over HTTP.
  }, 60000);

  it("counts a user's repeated conversions once", async () => {
    const flag = await createActiveFlag(`dedupe-${Date.now()}`);
    const userId = `dedupe-user-${Date.now()}`;
    await evaluateUser(flag.key, userId);

    for (let i = 0; i < 3; i += 1) {
      const res = await trackRequest({
        flagKey: flag.key,
        userId,
        metric: "conversion",
        value: 1,
      });
      expect(res.status).toBe(200);
    }

    const results = (await settledResults(flag.id, 1, 1)) as {
      variants: Array<{ participants: number; conversions: number }>;
    };
    const conversions = results.variants.reduce(
      (sum, variant) => sum + variant.conversions,
      0,
    );
    const participants = results.variants.reduce(
      (sum, variant) => sum + variant.participants,
      0,
    );
    expect(conversions).toBe(1);
    expect(participants).toBe(1);
  });

  it("reports no significance when conversion rates are equal", async () => {
    const flag = await createActiveFlag(`equal-${Date.now()}`);

    for (let i = 0; i < 100; i++) {
      await evaluateUser(flag.key, `equal-user-${i}`);
      if (i % 2 === 0) {
        await trackRequest({
          flagKey: flag.key,
          userId: `equal-user-${i}`,
          metric: "conversion",
          value: 1,
        });
      }
    }

    const results = await settledResults(flag.id, 100, 50);
    const byKey = new Map<string, any>(
      results.variants.map((v: any) => [v.key, v]),
    );

    expect(byKey.get("treatment").isSignificant).toBe(false);
    expect(results.recommendation.action).toBe("continue");
    // 100 sequential evaluations over HTTP.
  }, 60000);

  it("serves the results dashboard on the admin surface", async () => {
    const flag = await createActiveFlag(`admin-results-${Date.now()}`);
    for (let i = 0; i < 20; i++) {
      await evaluateUser(flag.key, `admin-results-user-${i}`);
    }

    const results = (await settledResults(flag.id, 20, 0)) as {
      variants: Array<{ participants: number }>;
    };
    expect(
      results.variants.reduce((sum, variant) => sum + variant.participants, 0),
    ).toBe(20);

    const unauthorized = await fetch(
      `${baseUrl}/api/projects/${await flagProjectId()}/feature-flags/${flag.id}/results`,
    );
    expect(unauthorized.status).toBe(401);
  });

  it("promotes the winning variant", async () => {
    const flag = await createActiveFlag(`promote-${Date.now()}`);

    let tracked = 0;
    for (let i = 0; i < 100; i++) {
      const evaluation = await evaluateUser(flag.key, `promote-user-${i}`);
      const converts = evaluation.variant === "treatment" ? i % 2 === 0 : false;
      if (converts) {
        tracked += 1;
        await trackRequest({
          flagKey: flag.key,
          userId: `promote-user-${i}`,
          metric: "conversion",
          value: 1,
        });
      }
    }
    await settledResults(flag.id, 100, tracked);

    const res = await adminRequest(
      "POST",
      `/api/projects/${await flagProjectId()}/feature-flags/${flag.id}/promote`,
      { key: "treatment" },
    );
    expect(res.status).toBe(200);
    const promoted = (await res.json()) as FeatureFlag;
    const promotedVariants = promoted.variants;

    // Every arm is retired and the winner's value becomes the default.
    expect(promotedVariants.map((variant) => variant.weight)).toEqual([0, 0]);
    expect(promoted.value).toBe("treatment");
    const served = await evaluateUser(
      flag.key,
      `promote-new-user-${Date.now()}`,
    );
    expect(served).toMatchObject({ variant: "default", value: "treatment" });
    // 100 sequential evaluations plus ~50 tracked conversions over HTTP.
  }, 60000);

  it("rejects promoting an unknown, insignificant or omitted winner", async () => {
    const flag = await createActiveFlag(`nopromote-${Date.now()}`);

    for (const body of [{ key: "nope" }, { key: "control" }, undefined]) {
      const res = await adminRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/${flag.id}/promote`,
        body,
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(
        "No significant winner to promote yet",
      );
    }
  });

  it("records tracked conversions for unevaluated users via fallback", async () => {
    const flag = await createActiveFlag(`untracked-${Date.now()}`);

    const res = await trackRequest({
      flagKey: flag.key,
      userId: "never-evaluated",
      metric: "conversion",
      value: 1,
    });
    expect(res.status).toBe(200);
    const recorded = (await res.json()) as { variantKey: string };
    expect(["control", "treatment"]).toContain(recorded.variantKey);

    const results = (await settledResults(flag.id, 1, 1)) as {
      variants: Array<{ key: string; conversions: number }>;
    };
    const total = results.variants.reduce(
      (sum, variant) => sum + variant.conversions,
      0,
    );
    expect(total).toBe(1);

    const unknownFlag = await trackRequest({
      flagKey: "does-not-exist",
      userId: "someone",
      metric: "conversion",
      value: 1,
    });
    expect(unknownFlag.status).toBe(404);
  });

  it("bulk-evaluates only the flags of the key's project", async () => {
    const own = await createActiveFlag(`own-${Date.now()}`);
    const foreignKey = `foreign-${Date.now()}`;
    const foreignProjectId = (await startTestApp()).projectId;
    const created = await adminRequest(
      "POST",
      `/api/projects/${foreignProjectId}/feature-flags`,
      {
        key: foreignKey,
        type: "boolean",
        value: false,
      },
    );
    expect(created.status).toBe(200);

    const res = await evaluateFlags({ targetingKey: "some-user" });
    expect(res.status).toBe(200);
    const keys = ((await res.json()) as { flags: FlagEvaluation[] }).flags.map(
      (entry) => entry.key,
    );
    expect(keys).toContain(own.key);
    expect(keys).not.toContain(foreignKey);
  });

  it("keeps results and participants off the public surface", async () => {
    const flag = await createActiveFlag(`public-${Date.now()}`);
    await evaluateUser(flag.key, "public-user");

    // The SDK-facing surface evaluates and tracks; it never reads the
    // measurement back.
    for (const path of [
      `/api/benemetrics/flags/${flag.id}/results`,
      `/api/benemetrics/flags/${flag.id}/users`,
      `/api/benemetrics/flags/${flag.id}/user/public-user`,
    ]) {
      const res = await fetch(`${baseUrl}${path}`);
      expect(res.status).toBe(404);
    }
  });

  it("streams refetchEvaluation change events over SSE", async () => {
    const flag = await createActiveFlag(`sse-${Date.now()}`);

    const streamRes = await fetch(
      `${baseUrl}/ofrep/v1/events?sentry_key=${encodeURIComponent((await benemetricsApp()).publicKey)}`,
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain(
      "text/event-stream",
    );

    const reader = streamRes.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    await adminRequest(
      "PATCH",
      `/api/projects/${await flagProjectId()}/feature-flags/${flag.id}`,
      {
        description: "Renamed Experiment",
      },
    );

    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += typeof value === "string" ? value : decoder.decode(value);
      if (buffer.includes('"type":"refetchEvaluation"')) break;
    }
    expect(buffer).toContain('"type":"refetchEvaluation"');
    await reader.cancel();

    // The event carries the ETag the writer filled the cache under, so it
    // is the one evaluation now serves.
    const event = JSON.parse(
      buffer
        .split("\n")
        .find((line) => line.includes('"type":"refetchEvaluation"'))!
        .replace(/^data:\s*/, ""),
    ) as { etag: string };
    const evaluated = await fetch(
      `${baseUrl}/ofrep/v1/evaluate/flags?sentry_key=${encodeURIComponent((await benemetricsApp()).publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: { targetingKey: "sse-user" } }),
      },
    );
    expect(evaluated.headers.get("etag")).toBe(event.etag);
  }, 30000);

  it("closes the OFREP stream when its change subscription fails", async () => {
    const app = await benemetricsApp();
    let rejectSubscription!: (error: Error) => void;
    let unsubscribed = false;
    const next = new Promise<IteratorResult<never>>((_, reject) => {
      rejectSubscription = reject;
    });
    const subscription = {
      [Symbol.asyncIterator]: () => ({ next: () => next }),
      unsubscribe: () => {
        unsubscribed = true;
      },
    } as unknown as ReturnType<typeof nats.subscribe>;
    const spy = spyOn(nats, "subscribe").mockReturnValue(subscription);
    const previousInterval = process.env.OFREP_PING_INTERVAL_MS;
    process.env.OFREP_PING_INTERVAL_MS = "100";
    try {
      const response = await fetch(
        `${baseUrl}/ofrep/v1/events?sentry_key=${encodeURIComponent(app.publicKey)}`,
      );
      const reader = response.body!.getReader();
      await reader.read();
      rejectSubscription(new Error("subscription failed"));
      const result = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("stream did not close")), 500),
        ),
      ]);
      expect(result.done).toBe(true);
      expect(unsubscribed).toBe(true);
    } finally {
      spy.mockRestore();
      if (previousInterval === undefined)
        delete process.env.OFREP_PING_INTERVAL_MS;
      else process.env.OFREP_PING_INTERVAL_MS = previousInterval;
    }
  });

  describe("OFREP single-flag evaluation", () => {
    async function evaluateSingle(
      key: string,
      targetingKey: string,
      context?: Record<string, unknown>,
    ): Promise<Response> {
      const app = await benemetricsApp();
      const url = new URL(`${baseUrl}/ofrep/v1/evaluate/flags/${key}`);
      url.searchParams.set("sentry_key", app.publicKey);
      return await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: { targetingKey, ...context } }),
      });
    }

    it("evaluates a single flag for a targeting key", async () => {
      const flag = await createActiveFlag(`ofrep-${Date.now()}`);

      const res = await evaluateSingle(flag.key, "user-1");
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        key: string;
        variant: string;
        value: unknown;
        reason: string;
        errorCode?: string;
      };
      expect(data.key).toBe(flag.key);
      expect(data.errorCode).toBeUndefined();
      expect(data.reason).toBe("SPLIT");
      expect(data.value).toBe(data.variant);
      // The single-flag route buckets exactly like the bulk route.
      expect(data.variant).toBe(
        (await evaluateUser(flag.key, "user-1")).variant,
      );
    });

    it("answers FLAG_NOT_FOUND with a 404 for unknown flags", async () => {
      const res = await evaluateSingle(`missing-${Date.now()}`, "user-1");
      expect(res.status).toBe(404);
      const data = (await res.json()) as any;
      expect(data.errorCode).toBe("FLAG_NOT_FOUND");
      expect(typeof data.key).toBe("string");
    });

    it("evaluates without a targeting key", async () => {
      const flag = await createActiveFlag(`ofrep-req-${Date.now()}`);
      const app = await benemetricsApp();
      const url = new URL(`${baseUrl}/ofrep/v1/evaluate/flags/${flag.key}`);
      url.searchParams.set("sentry_key", app.publicKey);
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: {} }),
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        key: string;
        variant: string;
        errorCode?: string;
      };
      expect(data.key).toBe(flag.key);
      expect(data.errorCode).toBeUndefined();
      expect(["control", "treatment"]).toContain(data.variant);
    });
  });
});
