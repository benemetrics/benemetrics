/**
 * Integration: flag measurement across services. OFREP evaluations and
 * tracked conversions reach ClickHouse through NATS and come back as
 * results; flag changes reach SDKs over NATS-backed SSE, with the ETag the
 * cache now serves, and each stream pings on its own timer. Evaluation,
 * the statistics and the route checks are unit tests.
 */

import { describe, it, expect, beforeAll, spyOn } from "bun:test";
import { nats } from "../nats";
import { chInsert } from "clickhouse/client";
import { flagMetrics } from "clickhouse/schema/flag-metrics";
import { featureFlagDAO } from "db/dao/feature-flags";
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

const total = (variants: VariantResult[], field: keyof VariantResult) =>
  variants.reduce((sum, variant) => sum + (variant[field] as number), 0);

// Exposures and conversions reach ClickHouse through NATS, so the stats
// catch up a moment after the requests: wait until the totals settle.
async function settledResults(
  flagId: string,
  participants: number,
  conversions: number,
): Promise<VariantResult[]> {
  return await waitFor(
    async () => {
      const response = await admin(
        "GET",
        `/api/projects/${app.projectId}/feature-flags/${flagId}/results`,
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { variants: VariantResult[] })
        .variants;
    },
    (variants) =>
      total(variants, "participants") === participants &&
      total(variants, "conversions") === conversions,
  );
}

/** Reads the event stream until it carries `marker`, poking every 100ms. */
async function readUntil(
  response: Response,
  marker: string,
  poke: () => unknown = () => {},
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

    const variants = await settledResults(flag.id, 20, 1);
    expect(total(variants, "participants")).toBe(20);
    expect(total(variants, "conversions")).toBe(1);
  });

  it("separates measurements after a variant changes and counts a conversion before its exposure", async () => {
    const flag = await activeFlag();
    const track = () => sdk("/api/benemetrics/flags/track", { flagKey: flag.key, userId: "revision-user", metric: "conversion" });
    expect((await track()).status).toBe(200);
    await settledResults(flag.id, 1, 1);
    const updated = await admin("PATCH", `/api/projects/${app.projectId}/feature-flags/${flag.id}`, {
      type: "string", variants: [
        { key: "control", name: "Control", value: "control", weight: 50 },
        { key: "treatment", name: "Treatment", value: "different", weight: 50 },
      ],
    });
    expect(updated.status).toBe(200);
    expect(total(await settledResults(flag.id, 0, 0), "participants")).toBe(0);
    const current = await featureFlagDAO.findById(flag.id, app.projectId);
    if (!current) throw new Error("Flag disappeared");
    await chInsert(flagMetrics, [{ projectId: app.projectId, flagId: flag.id, measurementVersion: current.measurementVersion, variantKey: "treatment", userId: "late-exposure", metricName: "conversion", value: 1 }]);
    const counts = await settledResults(flag.id, 1, 1);
    expect(counts.find((variant) => variant.key === "treatment")).toMatchObject({ participants: 1, conversions: 1 });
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

    const variants = await settledResults(flag.id, 1, 1);
    expect(
      variants.find((variant) => variant.key === variantKey),
    ).toMatchObject({ participants: 1, conversions: 1 });
  });
});

it("matches a segment created after the project config was cached", async () => {
  const created = await admin("POST", `/api/projects/${app.projectId}/feature-flags`, {
    key: `flag-${uniq()}`, type: "boolean", value: false,
    variants: [{ key: "on", name: "On", value: true, weight: 100 }],
  });
  expect(created.status).toBe(200);
  const flag = await created.json() as { id: string };
  const dryRun = (segments: string[] = []) => admin("POST", `/api/projects/${app.projectId}/feature-flags/${flag.id}/dry-run`, { targetingKey: "preview-user", segments });
  expect((await dryRun()).status).toBe(200);
  const response = await admin("POST", `/api/projects/${app.projectId}/feature-flags/segments`, { name: `late-${uniq()}`, rules: [] });
  expect(response.status).toBe(200);
  const segment = await response.json() as { id: string };
  expect(await (await dryRun([segment.id])).json()).toMatchObject({ variant: "on", reason: "SPLIT" });
});

describe("flag event stream", () => {
  it("tells SDKs to refetch when a flag changes", async () => {
    const flag = await activeFlag();
    const stream = await sdk("/ofrep/v1/events");
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    expect(stream.headers.get("access-control-allow-origin")).toBe("*");

    const buffer = await readUntil(stream, '"type":"refetchEvaluation"', () =>
      admin(
        "PATCH",
        `/api/projects/${app.projectId}/feature-flags/${flag.id}`,
        { type: "string", description: uniq() },
      ),
    );
    // The event carries the ETag the writer filled the cache under, so it
    // is the one evaluation now serves.
    const event = JSON.parse(
      buffer
        .split("\n")
        .find((line) => line.includes('"type":"refetchEvaluation"'))!
        .replace(/^data:\s*/, ""),
    ) as { etag: string };
    const evaluated = await sdk("/ofrep/v1/evaluate/flags", {
      context: { targetingKey: "sse-user" },
    });
    expect(evaluated.headers.get("etag")).toBe(event.etag);
  }, 30000);

  it("closes the OFREP stream when its change subscription fails", async () => {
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
      const response = await sdk("/ofrep/v1/events");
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

  it("pings on the stream's own keepalive", async () => {
    const stream = await sdk("/ofrep/v1/events");
    expect(await readUntil(stream, '"type":"ping"')).toContain('"type":"ping"');
  }, 30000);
});
