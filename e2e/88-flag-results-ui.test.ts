/**
 * E2E Test: the numbers on the feature-flags page.
 *
 * Users are served a flag through the SDK surface and some of them convert;
 * the page, in a real browser, must show each arm's split, how many users
 * saw it, their conversion rate and, when one arm clearly wins, the
 * recommended winner.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  makeApiRequest,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
import { waitForTextInUI } from "./ui-helpers";

const api = makeApiRequest(() => testServer.baseUrl);
let testServer: TestServer;
let view: Bun.WebView;

const sdkUrl = (path: string) =>
  `${testServer.baseUrl}${path}?sentry_key=${encodeURIComponent(testServer.publicKey)}`;

async function createFlag(key: string): Promise<{ id: string; key: string }> {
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
        { key: "control", name: "Control", value: "control", weight: 50 },
        { key: "treatment", name: "Treatment", value: "treatment", weight: 50 },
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

async function serve(key: string, userId: string): Promise<string> {
  const response = await fetch(sdkUrl(`/ofrep/v1/evaluate/flags/${key}`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context: { targetingKey: userId } }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { variant: string }).variant;
}

async function convert(key: string, userId: string): Promise<void> {
  const response = await fetch(sdkUrl("/api/benemetrics/flags/track"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ flagKey: key, userId, metric: "conversion", value: 1 }),
  });
  expect(response.status).toBe(200);
}

async function participants(id: string): Promise<Record<string, number>> {
  const response = await api(
    "GET",
    `/api/projects/${testServer.projectId}/feature-flags/${id}/results`,
  );
  const body = (await response.json()) as {
    variants: Array<{ key: string; participants: number; conversions: number }>;
  };
  return Object.fromEntries(
    body.variants.map((variant) => [
      variant.key,
      variant.participants * 1000 + variant.conversions,
    ]),
  );
}

async function card(key: string): Promise<string> {
  await view.navigate(
    `${testServer.baseUrl}/projects/${testServer.projectId}/flags`,
  );
  await waitForTextInUI(view, key, 30000);
  return waitFor(
    async () =>
      (
        ((await view.evaluate(
          `document.querySelector('article[aria-label="Flag ${key}"]')?.innerText ?? ""`,
        )) as string) ?? ""
      ).replace(/\s+/g, " "),
    (text) =>
      text.includes("Results") &&
      text.includes("seen") &&
      !text.includes("seen --"),
    20000,
  );
}

describe("Feature flags page numbers", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("shows how many users saw each arm and how many converted, and the winner", async () => {
    const key = `ui-winner-${Date.now()}`;
    const flag = await createFlag(key);
    const seen = { control: 0, treatment: 0 } as Record<string, number>;
    const converted = { control: 0, treatment: 0 } as Record<string, number>;
    for (let i = 0; i < 200; i += 1) {
      const user = `ui-user-${i}`;
      const arm = await serve(key, user);
      seen[arm]! += 1;
      if (arm === "treatment" && i % 5 !== 0) {
        await convert(key, user);
        converted.treatment! += 1;
      }
    }
    await waitFor(
      () => participants(flag.id),
      (counts) =>
        counts.control === seen.control! * 1000 &&
        counts.treatment ===
          seen.treatment! * 1000 + converted.treatment!,
      40000,
    );

    const text = await card(key);
    const rate = (arm: string) =>
      ((converted[arm]! / seen[arm]!) * 100).toFixed(2);
    expect(text).toContain(
      `control 50% "control" seen ${seen.control} conversion ${rate("control")}%`,
    );
    expect(text).toContain(
      `treatment 50% "treatment" seen ${seen.treatment} conversion ${rate("treatment")}%`,
    );
    expect(text).toContain("Recommended winner: treatment");
  }, 180000);

  it("names no winner when nobody converted", async () => {
    const key = `ui-quiet-${Date.now()}`;
    const flag = await createFlag(key);
    const seen = { control: 0, treatment: 0 } as Record<string, number>;
    for (let i = 0; i < 60; i += 1) seen[await serve(key, `quiet-user-${i}`)]! += 1;
    await waitFor(
      () => participants(flag.id),
      (counts) =>
        counts.control === seen.control! * 1000 &&
        counts.treatment === seen.treatment! * 1000,
      40000,
    );

    const text = await card(key);
    expect(text).toContain(`seen ${seen.control} conversion 0.00%`);
    expect(text).toContain(`seen ${seen.treatment} conversion 0.00%`);
    expect(text).toContain("No conclusive winner yet");
    expect(text).not.toContain("Recommended winner");
  }, 120000);
});
