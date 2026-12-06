/**
 * E2E Test: flag measurement and promotion.
 *
 * Creates a flag, evaluates users through the OFREP surface, records
 * conversions, reads the per-variant results back, promotes the winning
 * variant and checks that every user is then served the winner.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  type TestServer,
  makeApiRequest,
  waitFor,
} from "./test-helpers";
const api = makeApiRequest(() => testServer.baseUrl);
let testServer: TestServer;

async function createMeasuredFlag(suffix: string): Promise<{
  id: string;
  key: string;
}> {
  // No groups means nobody: attach an explicit everyone group.
  const everyone = await api(
    "POST",
    `/api/projects/${testServer.projectId}/feature-flags/segments`,
    {
      projectId: testServer.projectId,
      name: `Everyone ${suffix}`,
      rules: [],
    },
  );
  const segment = (await everyone.json()) as { id: string };
  const response = await api(
    "POST",
    `/api/projects/${testServer.projectId}/feature-flags`,
    {
      projectId: testServer.projectId,
      key: `flag-${suffix}`,
      type: "string",
      value: "control",
      primaryMetric: "conversion",
      variants: [
        { key: "control", name: "Control", value: "control", weight: 50 },
        { key: "treatment", name: "Treatment", value: "treatment", weight: 50 },
      ],
      segments: [segment.id],
    },
  );
  expect(response.status).toBe(200);
  const flag = (await response.json()) as { id: string; key: string };
  const activated = await api(
    "POST",
    `/api/projects/${testServer.projectId}/feature-flags/${flag.id}/status`,
    {
      status: "active",
    },
  );
  expect(activated.status).toBe(200);
  return flag;
}

async function evaluate(
  key: string,
  userId: string,
): Promise<{ variant: string; value: unknown }> {
  const response = await fetch(
    `${testServer.baseUrl}/ofrep/v1/evaluate/flags?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context: { targetingKey: userId } }),
    },
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    flags: Array<{ key: string; variant: string; value: unknown }>;
  };
  const flag = body.flags.find((entry) => entry.key === key);
  expect(flag).toBeDefined();
  return flag!;
}

async function track(flagKey: string, userId: string): Promise<Response> {
  return fetch(
    `${testServer.baseUrl}/api/benemetrics/flags/track?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        flagKey,
        userId,
        metric: "conversion",
        value: 1,
      }),
    },
  );
}

describe("Flag promote and users", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("measures the variants and promotes the winner", async () => {
    const flag = await createMeasuredFlag(`promote-${Date.now()}`);
    let tracked = 0;
    for (let i = 0; i < 100; i += 1) {
      const evaluation = await evaluate(flag.key, `promote-user-${i}`);
      if (evaluation.variant === "treatment" && i % 2 === 0) {
        expect((await track(flag.key, `promote-user-${i}`)).status).toBe(200);
        tracked += 1;
      }
    }

    // Every evaluation is an exposure; only treatment users converted.
    const results = await waitFor(
      async () => {
        const response = await api(
          "GET",
          `/api/projects/${testServer.projectId}/feature-flags/results`,
        );
        const body = (await response.json()) as Record<
          string,
          {
            variants: Array<{
              key: string;
              participants: number;
              conversions: number;
            }>;
          }
        >;
        return body[flag.id]?.variants ?? [];
      },
      (variants) =>
        variants.reduce((sum, variant) => sum + variant.participants, 0) ===
          100 &&
        variants.find((variant) => variant.key === "treatment")?.conversions ===
          tracked,
      20000,
    );
    expect(
      results.find((variant) => variant.key === "control")?.conversions,
    ).toBe(0);

    const promoted = await api(
      "POST",
      `/api/projects/${testServer.projectId}/feature-flags/${flag.id}/promote`,
    );
    expect(promoted.status).toBe(200);
    const body = (await promoted.json()) as {
      variants: Array<{ key: string; weight: number }>;
      value: string;
    };
    // The winner becomes the default; every variant drops to 0%.
    expect(body.variants.every((entry) => entry.weight === 0)).toBe(true);
    expect(body.value).toBe("treatment");

    // Every user, measured or new, is now served the winner.
    for (const user of ["promote-user-1", "promote-user-2", "new-user"]) {
      expect((await evaluate(flag.key, user)).value).toBe("treatment");
    }
  }, 90000);

  it("rejects promoting without a significant winner", async () => {
    const flag = await createMeasuredFlag(`nopromote-${Date.now()}`);
    const response = await api(
      "POST",
      `/api/projects/${testServer.projectId}/feature-flags/${flag.id}/promote`,
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain(
      "No significant winner",
    );
  }, 30000);
});
