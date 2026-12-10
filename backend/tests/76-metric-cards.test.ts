/**
 * Metric cards: the per-app cards of the Performance tab. Each platform's
 * defaults are created with the app.
 */

import { describe, it, expect } from "bun:test";
import type { MetricCard } from "shared/metric-cards";
import {
  json,
  makeApiRequest,
  startTestApp,
  TEST_ORIGIN,
} from "./test-helpers";

const admin = makeApiRequest(() => TEST_ORIGIN);

const listCards = async (appId: string) =>
  json<MetricCard[]>(await admin("GET", `/api/apps/${appId}/metric-cards`));

describe("metric cards", () => {
  it("seeds each platform's default cards when the app is created", async () => {
    for (const [platform, labels] of [
      ["frontend", ["LCP", "INP", "CLS"]],
      ["mobile", ["Cold start", "Warm start", "Slow frames", "Frozen frames"]],
      ["backend", ["p95 latency", "Failure rate", "Requests/min"]],
      ["service", []],
    ] as const) {
      const app = await startTestApp(platform);
      const cards = await listCards(app.appId);
      expect(cards.map((card) => card.label)).toEqual([...labels]);
      const positions = cards.map((card) => card.position);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(new Set(positions).size).toBe(positions.length);
    }
    const frontend = await startTestApp("frontend");
    expect((await listCards(frontend.appId))[0]).toMatchObject({
      label: "LCP",
      metric: "lcp",
      dimension: null,
      summary: "p75",
      format: "duration",
      suffix: "",
    });
  }, 30000);
});
