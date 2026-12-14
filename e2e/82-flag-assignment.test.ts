/**
 * E2E Test: who gets which flag arm.
 *
 * Through the real HTTP surface: a user is served the same arm on every
 * request and on every route, whatever happens to the rest of the project;
 * the arms split the audience as weighted; and the results screen counts
 * each user under the arm they were served.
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

async function createFlag(
  key: string,
  weights: { control: number; treatment: number },
): Promise<{ id: string; key: string }> {
  const everyone = await api(
    "POST",
    `/api/projects/${testServer.projectId}/feature-flags/segments`,
    { projectId: testServer.projectId, name: `Everyone ${key}`, rules: [] },
  );
  const segment = (await everyone.json()) as { id: string };
  const created = await api(
    "POST",
    `/api/projects/${testServer.projectId}/feature-flags`,
    {
      projectId: testServer.projectId,
      key,
      type: "string",
      value: "control",
      primaryMetric: "conversion",
      variants: [
        {
          key: "control",
          name: "Control",
          value: "control",
          weight: weights.control,
        },
        {
          key: "treatment",
          name: "Treatment",
          value: "treatment",
          weight: weights.treatment,
        },
      ],
      segments: [segment.id],
    },
  );
  expect(created.status).toBe(200);
  const flag = (await created.json()) as { id: string; key: string };
  const activated = await api(
    "POST",
    `/api/projects/${testServer.projectId}/feature-flags/${flag.id}/status`,
    { status: "active" },
  );
  expect(activated.status).toBe(200);
  return flag;
}

const sdkUrl = (path: string) =>
  `${testServer.baseUrl}${path}?sentry_key=${encodeURIComponent(testServer.publicKey)}`;

async function evaluateAll(userId: string): Promise<Record<string, string>> {
  const response = await fetch(sdkUrl("/ofrep/v1/evaluate/flags"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context: { targetingKey: userId } }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    flags: Array<{ key: string; variant: string }>;
  };
  return Object.fromEntries(body.flags.map((flag) => [flag.key, flag.variant]));
}

async function evaluateOne(key: string, userId: string): Promise<string> {
  const response = await fetch(sdkUrl(`/ofrep/v1/evaluate/flags/${key}`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context: { targetingKey: userId } }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { variant: string }).variant;
}

const users = Array.from({ length: 300 }, (_, i) => `assign-user-${i}`);

async function armsOf(key: string): Promise<Record<string, string>> {
  const arms: Record<string, string> = {};
  for (const user of users) arms[user] = (await evaluateAll(user))[key]!;
  return arms;
}

describe("Flag assignment", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("serves a user the same arm on every request and on both routes", async () => {
    const flag = await createFlag(`stable-${Date.now()}`, {
      control: 50,
      treatment: 50,
    });
    for (const user of users.slice(0, 40)) {
      const first = (await evaluateAll(user))[flag.key];
      expect(["control", "treatment"]).toContain(first!);
      for (let repeat = 0; repeat < 3; repeat += 1) {
        expect((await evaluateAll(user))[flag.key]).toBe(first!);
      }
      expect(await evaluateOne(flag.key, user)).toBe(first!);
    }
  }, 60000);

  it("keeps every user's arm through edits that do not change the split", async () => {
    const flag = await createFlag(`edits-${Date.now()}`, {
      control: 50,
      treatment: 50,
    });
    const before = await armsOf(flag.key);

    const described = await api(
      "PATCH",
      `/api/projects/${testServer.projectId}/feature-flags/${flag.id}`,
      { type: "string", description: "an edit that leaves the split alone" },
    );
    expect(described.status).toBe(200);
    await createFlag(`neighbour-${Date.now()}`, { control: 10, treatment: 90 });
    for (const next of ["paused", "active"]) {
      const response = await api(
        "POST",
        `/api/projects/${testServer.projectId}/feature-flags/${flag.id}/status`,
        { status: next },
      );
      expect(response.status).toBe(200);
    }

    expect(await armsOf(flag.key)).toEqual(before);
  }, 120000);

  it("gives different flags independent splits for the same users", async () => {
    const left = await createFlag(`left-${Date.now()}`, {
      control: 50,
      treatment: 50,
    });
    const right = await createFlag(`right-${Date.now()}`, {
      control: 50,
      treatment: 50,
    });
    const leftArms = await armsOf(left.key);
    const rightArms = await armsOf(right.key);
    const same = users.filter((user) => leftArms[user] === rightArms[user]);
    expect(same.length).toBeGreaterThan(users.length * 0.35);
    expect(same.length).toBeLessThan(users.length * 0.65);
  }, 120000);

  it("splits the audience as weighted", async () => {
    const even = await createFlag(`even-${Date.now()}`, {
      control: 50,
      treatment: 50,
    });
    const skewed = await createFlag(`skewed-${Date.now()}`, {
      control: 90,
      treatment: 10,
    });
    const evenArms = Object.values(await armsOf(even.key));
    const skewedArms = Object.values(await armsOf(skewed.key));
    const share = (arms: string[]) =>
      arms.filter((arm) => arm === "treatment").length / arms.length;
    expect(share(evenArms)).toBeGreaterThan(0.4);
    expect(share(evenArms)).toBeLessThan(0.6);
    expect(share(skewedArms)).toBeGreaterThan(0.04);
    expect(share(skewedArms)).toBeLessThan(0.17);
  }, 120000);

  it("counts every user under the arm they were served", async () => {
    const flag = await createFlag(`counted-${Date.now()}`, {
      control: 50,
      treatment: 50,
    });
    const arms = await armsOf(flag.key);
    const served = { control: 0, treatment: 0 } as Record<string, number>;
    for (const arm of Object.values(arms)) served[arm] = served[arm]! + 1;

    const counted = await waitFor(
      async () => {
        const response = await api(
          "GET",
          `/api/projects/${testServer.projectId}/feature-flags/${flag.id}/results`,
        );
        const body = (await response.json()) as {
          variants: Array<{ key: string; participants: number }>;
        };
        return Object.fromEntries(
          body.variants.map((variant) => [variant.key, variant.participants]),
        );
      },
      (participants) =>
        participants.control === served.control &&
        participants.treatment === served.treatment,
      30000,
    );
    expect(counted).toEqual(served);
  }, 90000);
});
