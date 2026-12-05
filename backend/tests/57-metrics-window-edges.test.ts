/**
 * API/unit Test: metrics read-window edges.
 *
 * Covers the remaining untested lines of `backend/routes/metrics.ts`:
 *   - autoStepSeconds: 60 / 300 / 3600 buckets
 *   - explicit stepSeconds and the upper step bound (400)
 *   - breakdown limit bounds (400) and unknown app (404)
 */

import { describe, it, expect } from "bun:test";
import { metricsDAO } from "clickhouse";
import { autoStepSeconds } from "../routes/authenticated/metrics";
import {
  startTestApp,
  TEST_ORIGIN,
  makeApiRequest,
  json,
} from "./test-helpers";
const admin = makeApiRequest(() => TEST_ORIGIN);

const HOUR = 60 * 60 * 1000;

describe("autoStepSeconds", () => {
  it("buckets the window at 60 / 300 / 3600 seconds", () => {
    expect(autoStepSeconds(1 * HOUR)).toBe(60);
    expect(autoStepSeconds(6 * HOUR)).toBe(60);
    expect(autoStepSeconds(6 * HOUR + 1)).toBe(300);
    expect(autoStepSeconds(48 * HOUR)).toBe(300);
    expect(autoStepSeconds(48 * HOUR + 1)).toBe(3600);
  });
});

describe("Metrics window validation", () => {
  it("buckets the series on an explicit stepSeconds", async () => {
    const app = await startTestApp();
    const base = Math.floor(Date.now() / 120_000) * 120_000 - 240_000;
    // Two samples in the first 120s bucket, one in the next.
    await metricsDAO.insert(
      [10, 70, 130].map((offsetSeconds, index) => ({
        projectId: app.projectId,
        appId: app.appId,
        eventId: crypto.randomUUID(),
        metric: "duration",
        value: (index + 1) * 100,
        dimension: "GET /step",
        tags: {},
        receivedAt: new Date(base + offsetSeconds * 1000).toISOString(),
      })),
    );
    const from = new Date(base).toISOString();
    const to = new Date(base + 240_000).toISOString();
    const response = await admin(
      "GET",
      `/api/apps/${app.appId}/metrics/series?metric=duration&stepSeconds=120&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    );
    expect(response.status).toBe(200);
    const series = await json<{
      points: Array<{ bucketStart: string; count: number; mean: number }>;
    }>(response);
    expect(
      series.points.map((point) => [
        Date.parse(point.bucketStart) - base,
        point.count,
        point.mean,
      ]),
    ).toEqual([
      [0, 2, 150],
      [120_000, 1, 300],
    ]);
  });

  it("rejects a step above the maximum (400)", async () => {
    const app = await startTestApp();
    const response = await admin(
      "GET",
      `/api/apps/${app.appId}/metrics/series?metric=duration&stepSeconds=86401`,
    );
    expect(response.status).toBe(400);
  });

  it("rejects out-of-range breakdown limits (400)", async () => {
    const app = await startTestApp();
    for (const limit of [0, 101]) {
      const response = await admin(
        "GET",
        `/api/apps/${app.appId}/metrics/breakdown?metric=duration&limit=${limit}`,
      );
      expect(response.status).toBe(400);
    }
  });

  it("404s an unknown app on breakdown", async () => {
    const response = await admin(
      "GET",
      `/api/apps/${crypto.randomUUID()}/metrics/breakdown?metric=duration`,
    );
    expect(response.status).toBe(404);
  });
});
