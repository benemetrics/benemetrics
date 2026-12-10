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

  it("adds a card at the end and refuses a 13th", async () => {
    const app = await startTestApp("service");
    const spec = {
      label: "Queue",
      metric: "queue_depth",
      summary: "latest",
      format: "number",
    };
    for (let i = 0; i < 12; i++) {
      const added = await admin(
        "POST",
        `/api/apps/${app.appId}/metric-cards`,
        spec,
      );
      expect(added.status).toBe(200);
    }
    const over = await admin(
      "POST",
      `/api/apps/${app.appId}/metric-cards`,
      spec,
    );
    expect(over.status).toBe(409);
    const cards = await listCards(app.appId);
    expect(cards).toHaveLength(12);
    expect(cards[0]).toMatchObject({ ...spec, dimension: null, suffix: "" });
    expect(cards.at(-1)!.position).toBeGreaterThan(cards[0]!.position);
  }, 30000);

  it("trims the metric and caps the dimension", async () => {
    const app = await startTestApp("service");
    const url = `/api/apps/${app.appId}/metric-cards`;
    const added = await admin("POST", url, {
      label: "Paint",
      metric: " lcp ",
      summary: "p75",
      format: "duration",
    });
    expect((await json<MetricCard>(added)).metric).toBe("lcp");
    const long = await admin("POST", url, {
      label: "Long",
      metric: "lcp",
      dimension: "x".repeat(201),
      summary: "p75",
      format: "duration",
    });
    expect(long.status).toBe(400);
  }, 30000);

  it("edits and moves a card, scoped to its app", async () => {
    const app = await startTestApp("frontend");
    const other = await startTestApp("frontend");
    const [lcp] = await listCards(app.appId);
    const url = `/api/apps/${app.appId}/metric-cards/${lcp!.id}`;

    const edited = await admin("PATCH", url, { label: "Paint", position: 10 });
    expect(edited.status).toBe(200);
    expect(await json<MetricCard>(edited)).toMatchObject({
      id: lcp!.id,
      label: "Paint",
      position: 10,
      metric: "lcp",
    });
    expect((await listCards(app.appId)).map((card) => card.label)).toEqual([
      "INP",
      "CLS",
      "Paint",
    ]);

    const foreign = await admin(
      "PATCH",
      `/api/apps/${other.appId}/metric-cards/${lcp!.id}`,
      { label: "Stolen" },
    );
    expect(foreign.status).toBe(404);
    expect((await listCards(app.appId)).at(-1)!.label).toBe("Paint");

    expect((await admin("PATCH", url, { summary: "p42" })).status).toBe(400);
    expect((await admin("PATCH", url, { color: "red" })).status).toBe(400);
  }, 30000);

  it("removes a card idempotently, never another app's", async () => {
    const app = await startTestApp("frontend");
    const other = await startTestApp("frontend");
    const [lcp, inp] = await listCards(app.appId);
    const url = `/api/apps/${app.appId}/metric-cards/${lcp!.id}`;
    expect((await admin("DELETE", url)).status).toBe(200);
    expect((await admin("DELETE", url)).status).toBe(200);
    expect(
      (
        await admin(
          "DELETE",
          `/api/apps/${other.appId}/metric-cards/${inp!.id}`,
        )
      ).status,
    ).toBe(200);
    expect((await listCards(app.appId)).map((card) => card.label)).toEqual([
      "INP",
      "CLS",
    ]);
  }, 30000);

  it("resets to the platform defaults", async () => {
    const app = await startTestApp("frontend");
    for (const card of await listCards(app.appId))
      await admin("DELETE", `/api/apps/${app.appId}/metric-cards/${card.id}`);
    const custom = {
      label: "Custom",
      metric: "ttfb",
      summary: "p95",
      format: "duration",
    };
    await admin("POST", `/api/apps/${app.appId}/metric-cards`, custom);
    const reset = await admin(
      "POST",
      `/api/apps/${app.appId}/metric-cards/reset`,
    );
    expect(reset.status).toBe(200);
    expect((await json<MetricCard[]>(reset)).map((card) => card.label)).toEqual(
      ["LCP", "INP", "CLS"],
    );
    expect((await listCards(app.appId)).map((card) => card.label)).toEqual([
      "LCP",
      "INP",
      "CLS",
    ]);

    const service = await startTestApp("service");
    await admin("POST", `/api/apps/${service.appId}/metric-cards`, custom);
    const emptied = await admin(
      "POST",
      `/api/apps/${service.appId}/metric-cards/reset`,
    );
    expect(emptied.status).toBe(200);
    expect(await json<MetricCard[]>(emptied)).toEqual([]);
    expect(await listCards(service.appId)).toEqual([]);
  }, 30000);
});
