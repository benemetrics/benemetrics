/**
 * Integration: flag measurement across services. OFREP evaluations and
 * tracked conversions land in ClickHouse and come back as results; flag
 * changes and the heartbeat reach SDKs over NATS-backed SSE. Evaluation,
 * the statistics and the route checks are unit tests.
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { FLAG_PING, nats } from "../nats";
import {
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  type TestApp,
  makeApiRequest,
  uniq,
} from "./test-helpers";

const admin = makeApiRequest(() => TEST_ORIGIN);

interface VariantResult {
  key: string;
  participants: number;
  conversions: number;
}

let app: TestApp;

beforeAll(async () => {
  app = await startTestApp();
});

function sdk(path: string, body?: unknown): Promise<Response> {
  const url = new URL(`${TEST_ORIGIN}${path}`);
  url.searchParams.set("sentry_key", app.publicKey);
  return fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** An active 50/50 flag served to everyone. */
async function activeFlag(): Promise<{ id: string; key: string }> {
  const everyone = await admin(
    "POST",
    `/api/projects/${app.projectId}/feature-flags/segments`,
    { name: `Everyone ${uniq()}`, rules: [] },
  );
  const created = await admin(
    "POST",
    `/api/projects/${app.projectId}/feature-flags`,
    {
      key: `flag-${uniq()}`,
      type: "string",
      value: "control",
      variants: [
        { key: "control", name: "Control", value: "control", weight: 50 },
        { key: "treatment", name: "Treatment", value: "treatment", weight: 50 },
      ],
      segments: [((await everyone.json()) as { id: string }).id],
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

async function results(flagId: string): Promise<VariantResult[]> {
  const response = await admin(
    "GET",
    `/api/projects/${app.projectId}/feature-flags/results`,
  );
  expect(response.status).toBe(200);
  return (
    (await response.json()) as Record<string, { variants: VariantResult[] }>
  )[flagId]!.variants;
}

const total = (variants: VariantResult[], field: keyof VariantResult) =>
  variants.reduce((sum, variant) => sum + (variant[field] as number), 0);

/** Reads the event stream until it carries `marker`. */
async function readUntil(
  response: Response,
  marker: string,
  poke: () => unknown,
): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const timer = setInterval(poke, 100);
  try {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !buffer.includes(marker)) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += typeof value === "string" ? value : decoder.decode(value);
    }
  } finally {
    clearInterval(timer);
    await reader.cancel();
  }
  return buffer;
}

describe("flag measurement", () => {
  it("counts each evaluated user once, and their repeated conversions once", async () => {
    const flag = await activeFlag();
    for (let i = 0; i < 20; i += 1)
      expect(
        (
          await sdk("/ofrep/v1/evaluate/flags", {
            context: { targetingKey: `user-${i}` },
          })
        ).status,
      ).toBe(200);
    for (let i = 0; i < 3; i += 1)
      expect(
        (
          await sdk("/api/benemetrics/flags/track", {
            flagKey: flag.key,
            userId: "user-0",
            metric: "conversion",
          })
        ).status,
      ).toBe(200);

    const variants = await results(flag.id);
    expect(total(variants, "participants")).toBe(20);
    expect(total(variants, "conversions")).toBe(1);
  });

  it("counts a conversion from a user never evaluated, under their bucket", async () => {
    const flag = await activeFlag();
    const tracked = await sdk("/api/benemetrics/flags/track", {
      flagKey: flag.key,
      userId: `ghost-${uniq()}`,
      metric: "conversion",
    });
    expect(tracked.status).toBe(200);
    const { variantKey } = (await tracked.json()) as { variantKey: string };

    const variants = await results(flag.id);
    expect(
      variants.find((variant) => variant.key === variantKey),
    ).toMatchObject({ participants: 1, conversions: 1 });
  });
});

describe("flag event stream", () => {
  it("tells SDKs to refetch when a flag changes", async () => {
    const flag = await activeFlag();
    const stream = await sdk("/ofrep/v1/events");
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");

    const buffer = await readUntil(stream, '"type":"refetchEvaluation"', () =>
      admin(
        "PATCH",
        `/api/projects/${app.projectId}/feature-flags/${flag.id}`,
        { description: uniq() },
      ),
    );
    expect(buffer).toContain('"type":"refetchEvaluation"');
    expect(buffer).toContain('"etag"');
  }, 30000);

  it("sends a PING on each heartbeat", async () => {
    const stream = await sdk("/ofrep/v1/events");
    expect(
      await readUntil(stream, '"type":"ping"', () => nats.publish(FLAG_PING)),
    ).toContain('"type":"ping"');
  }, 30000);
});
