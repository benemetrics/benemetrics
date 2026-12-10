/**
 * Hop 4 — ClickHouse -> metrics API reads.
 *
 * Samples are seeded directly (bypassing ingestion entirely); the metrics
 * API must serve them: a bucketed series with quantiles and the auto
 * step, a dimension breakdown, and the project / app / environment
 * scopes. ClickHouse is the samples store — no ingestion involved.
 */

import { describe, it, expect } from "bun:test";
import { oidcProvider } from "e2e/oidc-provider";
import { metricsDAO } from "clickhouse";
import type { MetricSummary } from "shared/metric-cards";
import {
  ADMIN_HEADERS,
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
} from "./test-helpers";
interface SeriesBody {
  metric: string;
  unit: string;
  points: Array<{
    dimension: string;
    bucketStart: string;
    count: number;
    mean: number;
    p50: number;
    p95: number;
    p99: number;
  }>;
}

interface BreakdownBody {
  data: Array<{
    dimension: string;
    count: number;
    mean: number;
    p50: number;
    p75: number;
    p95: number;
    p99: number;
  }>;
}

describe("Hop 4: ClickHouse -> metrics reads", () => {
  it("serves a seeded series bucketed with quantiles", async () => {
    const app = await startTestApp();
    const eventId = crypto.randomUUID();
    // Everything lands in the current minute bucket; the window spans
    // 11 minutes, which the route auto-steps at 1m.
    const base = Math.floor(Date.now() / 60_000) * 60_000;
    const values = [100, 200, 300, 400];
    await metricsDAO.insert(
      values.map((value, index) => ({
        projectId: app.projectId,
        appId: app.appId,
        eventId,
        metric: "duration",
        value,
        dimension: "GET /checkout",
        tags: {},
        receivedAt: new Date(base + 5_000 + index * 1_000).toISOString(),
      })),
    );
    // A different metric in the same window must not leak into the series.
    await metricsDAO.insert([
      {
        projectId: app.projectId,
        appId: app.appId,
        eventId,
        metric: "lcp",
        value: 1234,
        dimension: "GET /checkout",
        tags: {},
        receivedAt: new Date(base + 10_000).toISOString(),
      },
    ]);

    const from = new Date(base - 10 * 60_000).toISOString();
    const to = new Date(base + 60_000).toISOString();
    const response = await fetch(
      `${TEST_ORIGIN}/api/apps/${app.appId}/metrics/series?metric=duration&from=${from}&to=${to}`,
      { headers: ADMIN_HEADERS },
    );
    expect(response.status).toBe(200);
    const series = (await response.json()) as SeriesBody;

    expect(series.metric).toBe("duration");
    expect(series.unit).toBe("millisecond");
    expect(series.points).toHaveLength(1);
    const point = series.points[0]!;
    expect(Date.parse(point.bucketStart)).toBe(base);
    expect(point.count).toBe(4);
    expect(point.mean).toBe(250);
    expect(point.p50).toBeCloseTo(250);
    expect(point.p95).toBeCloseTo(385);
    expect(point.p99).toBeCloseTo(397);
  }, 20000);

  it("splits the series per dimension for the top dimensions", async () => {
    const app = await startTestApp();
    const base = Math.floor(Date.now() / 60_000) * 60_000;
    const sample = (dimension: string, value: number, offsetMs: number) => ({
      projectId: app.projectId,
      appId: app.appId,
      eventId: crypto.randomUUID(),
      metric: "duration",
      value,
      dimension,
      tags: {},
      receivedAt: new Date(base + offsetMs).toISOString(),
    });
    await metricsDAO.insert([
      // "GET /busy" has the most samples, across two minute buckets.
      sample("GET /busy", 10, 1_000),
      sample("GET /busy", 20, 2_000),
      sample("GET /busy", 30, 61_000),
      sample("GET /quiet", 40, 3_000),
      sample("GET /quiet", 50, 4_000),
      sample("GET /rare", 60, 5_000),
    ]);
    const from = new Date(base - 60_000).toISOString();
    const to = new Date(base + 2 * 60_000).toISOString();
    const series = (query: string) =>
      fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/metrics/series?metric=duration&from=${from}&to=${to}&stepSeconds=60&${query}`,
        { headers: ADMIN_HEADERS },
      );

    const top = (await (await series("top=2")).json()) as SeriesBody;
    expect(
      top.points.map((point) => [
        point.dimension,
        Date.parse(point.bucketStart) - base,
        point.count,
      ]),
    ).toEqual([
      ["GET /busy", 0, 2],
      ["GET /busy", 60_000, 1],
      ["GET /quiet", 0, 2],
    ]);

    // Without `top`, every dimension folds into one line.
    const folded = (await (await series("")).json()) as SeriesBody;
    expect(
      folded.points.map((point) => [point.dimension, point.count]),
    ).toEqual([
      ["", 5],
      ["", 1],
    ]);

    expect((await series("top=0")).status).toBe(400);
    expect((await series("top=101")).status).toBe(400);

    // ClickHouse aggregates every bucket of a read, so a read spanning too
    // many buckets is rejected.
    const huge = await fetch(
      `${TEST_ORIGIN}/api/apps/${app.appId}/metrics/series?metric=duration&from=1970-01-01T00:00:00.000Z&stepSeconds=1`,
      { headers: ADMIN_HEADERS },
    );
    expect(huge.status).toBe(400);
  }, 20000);

  it("breaks down by dimension and honors the scope filters", async () => {
    const app = await startTestApp();
    const secondApp = (await (
      await fetch(`${TEST_ORIGIN}/api/projects/${app.projectId}/apps`, {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          name: "Hop 4 Metrics Second App",
          platform: "frontend",
        }),
      })
    ).json()) as { id: string };
    const base = Math.floor(Date.now() / 60_000) * 60_000;
    const at = (offsetMs: number) => new Date(base + offsetMs).toISOString();
    await metricsDAO.insert([
      // Three samples on one dimension (of the app's default environment).
      {
        projectId: app.projectId,
        appId: app.appId,
        eventId: crypto.randomUUID(),
        metric: "duration",
        value: 10,
        dimension: "GET /checkout",
        tags: {},
        receivedAt: at(1_000),
      },
      {
        projectId: app.projectId,
        appId: app.appId,
        eventId: crypto.randomUUID(),
        metric: "duration",
        value: 20,
        dimension: "GET /checkout",
        tags: {},
        receivedAt: at(2_000),
      },
      {
        projectId: app.projectId,
        appId: app.appId,
        eventId: crypto.randomUUID(),
        metric: "duration",
        value: 30,
        dimension: "GET /checkout",
        tags: {},
        receivedAt: at(3_000),
      },
      {
        projectId: app.projectId,
        appId: app.appId,
        eventId: crypto.randomUUID(),
        metric: "duration",
        value: 50,
        dimension: "POST /orders",
        tags: {},
        receivedAt: at(4_000),
      },
      // A second app in the same project and environment.
      {
        projectId: app.projectId,
        appId: secondApp.id,
        eventId: crypto.randomUUID(),
        metric: "duration",
        value: 70,
        dimension: "GET /cart",
        tags: {},
        receivedAt: at(5_000),
      },
    ]);

    const from = new Date(base - 10 * 60_000).toISOString();
    const to = new Date(base + 60_000).toISOString();
    const breakdown = async (appId: string, limit?: number) =>
      (await (
        await fetch(
          `${TEST_ORIGIN}/api/apps/${appId}/metrics/breakdown?metric=duration&from=${from}&to=${to}${limit ? `&limit=${limit}` : ""}`,
          { headers: ADMIN_HEADERS },
        )
      ).json()) as BreakdownBody;

    const byFirstApp = await breakdown(app.appId);
    expect(byFirstApp.data.map((row) => row.dimension)).toEqual([
      "GET /checkout",
      "POST /orders",
    ]);
    expect(byFirstApp.data[0]).toMatchObject({
      dimension: "GET /checkout",
      count: 3,
      mean: 20,
      p50: 20,
    });
    expect(byFirstApp.data[0]!.p95).toBeCloseTo(29);

    const limited = await breakdown(app.appId, 1);
    expect(limited.data).toHaveLength(1);
    expect(limited.data[0]!.dimension).toBe("GET /checkout");

    const byApp = await breakdown(secondApp.id);
    expect(byApp.data).toEqual([
      {
        dimension: "GET /cart",
        count: 1,
        mean: 70,
        p50: 70,
        p75: 70,
        p95: 70,
        p99: 70,
      },
    ]);

    // There is no `total` mode: the summary read folds dimensions instead.
    const folded = (await (
      await fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/metrics/breakdown?metric=duration&from=${from}&to=${to}&total=true`,
        { headers: ADMIN_HEADERS },
      )
    ).json()) as BreakdownBody;
    expect(folded.data.map((row) => row.dimension)).toEqual([
      "GET /checkout",
      "POST /orders",
    ]);
    // No samples: no row (not a row of NaN quantiles).
    const empty = (await (
      await fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/metrics/breakdown?metric=no_such_metric`,
        { headers: ADMIN_HEADERS },
      )
    ).json()) as BreakdownBody;
    expect(empty.data).toEqual([]);
  }, 20000);

  it("summarises several metrics in one read", async () => {
    const app = await startTestApp("service");
    const base = Math.floor(Date.now() / 60_000) * 60_000 - 10 * 60_000;
    // Four scrapes a minute apart, each with its own eventId and receivedAt.
    const scrapes: Array<Array<[string, string, number]>> = [
      [
        ["jobs_total", 'queue="a"', 10],
        ["jobs_total", 'queue="b"', 1],
      ],
      [
        ["jobs_total", 'queue="a"', 15],
        ["jobs_total", 'queue="b"', 4],
      ],
      [
        ["jobs_total", 'queue="a"', 3],
        ["queue_depth", 'code="500",route="/pay"', 5],
        ["queue_depth", 'queue="b"', 7],
      ],
      [
        ["jobs_total", 'queue="a"', 8],
        ["queue_depth", 'code="500",route="/pay"', 2],
        ["queue_depth", 'queue="b"', 4],
      ],
    ];
    await metricsDAO.insert(
      scrapes.flatMap((samples, index) => {
        const eventId = crypto.randomUUID();
        const receivedAt = new Date(base + index * 60_000).toISOString();
        return samples.map(([metric, dimension, value]) => ({
          projectId: app.projectId,
          appId: app.appId,
          eventId,
          metric,
          value,
          dimension,
          tags: {},
          receivedAt,
        }));
      }),
    );
    const summary = (cards: unknown) =>
      fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/metrics/summary?cards=${encodeURIComponent(
          typeof cards === "string" ? cards : JSON.stringify(cards),
        )}&from=${new Date(base - 60_000).toISOString()}&to=${new Date().toISOString()}`,
        { headers: ADMIN_HEADERS },
      );

    const response = await summary([
      { metric: "jobs_total" },
      { metric: "jobs_total", dimension: 'queue="a"' },
      { metric: "queue_depth" },
      { metric: "queue_depth", dimension: 'code="500",route="/pay"' },
      { metric: "lcp" },
    ]);
    expect(response.status).toBe(200);
    const rows = ((await response.json()) as { data: MetricSummary[] }).data;
    const row = (metric: string, dimension: string | null) =>
      rows.find((r) => r.metric === metric && r.dimension === dimension);
    // A drop (15 -> 3) is a counter reset: 5 + 3 + 5 on "a", 3 on "b".
    expect(row("jobs_total", null)?.increase).toBe(16);
    expect(row("jobs_total", 'queue="a"')?.increase).toBe(13);
    expect(row("queue_depth", null)).toMatchObject({
      count: 4,
      mean: 4.5,
      latest: 6,
    });
    expect(row("queue_depth", 'code="500",route="/pay"')?.latest).toBe(2);
    expect(rows.some((r) => r.metric === "lcp")).toBe(false);

    // Two cards on one (metric, dimension) share one row, counted once.
    const twice = await summary([
      { metric: "queue_depth" },
      { metric: "queue_depth" },
    ]);
    expect(((await twice.json()) as { data: MetricSummary[] }).data).toEqual([
      expect.objectContaining({ count: 4, latest: 6, dimension: null }),
    ]);

    expect((await summary([])).status).toBe(400);
    expect(
      (await summary(Array.from({ length: 13 }, () => ({ metric: "x" }))))
        .status,
    ).toBe(400);
    expect((await summary("not-json")).status).toBe(400);
  }, 20000);

  it("rejects an inverted range and unknown apps", async () => {
    const app = await startTestApp();
    const now = Date.now();
    const inverted = await fetch(
      `${TEST_ORIGIN}/api/apps/${app.appId}/metrics/series?metric=duration&from=${new Date(now).toISOString()}&to=${new Date(now - 60_000).toISOString()}`,
      { headers: ADMIN_HEADERS },
    );
    expect(inverted.status).toBe(400);

    const unknownApp = await fetch(
      `${TEST_ORIGIN}/api/apps/${crypto.randomUUID()}/metrics/series?metric=duration`,
      { headers: ADMIN_HEADERS },
    );
    expect(unknownApp.status).toBe(404);

    const unauthenticated = await fetch(
      `${TEST_ORIGIN}/api/apps/${app.appId}/metrics/series?metric=duration`,
    );
    expect(unauthenticated.status).toBe(401);
  }, 20000);

  it("confines a non-admin read to their projects and apps", async () => {
    const owned = await startTestApp();
    const other = await startTestApp();
    const group = `metrics-scope-${crypto.randomUUID()}`;

    const rule = await fetch(`${TEST_ORIGIN}/api/permissions/rules`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        name: `Metrics Scope ${group}`,
        group,
        isEnabled: true,
        projectIds: [owned.projectId],
      }),
    });
    expect(rule.status).toBe(200);

    const token = await oidcProvider.sign({
      claims: { sub: `metrics-${group}`, groups: [group] },
    });
    const headers = { Authorization: `Bearer ${token}` };

    const base = Math.floor(Date.now() / 60_000) * 60_000;
    const sample = (projectId: string, appId: string, value: number) => ({
      projectId,
      appId,
      eventId: crypto.randomUUID(),
      metric: "duration",
      value,
      dimension: "GET /scoped",
      tags: {},
      receivedAt: new Date(base + 1_000).toISOString(),
    });
    await metricsDAO.insert([
      sample(owned.projectId, owned.appId, 100),
      sample(other.projectId, other.appId, 900),
    ]);

    const from = new Date(base - 10 * 60_000).toISOString();
    const to = new Date(base + 60_000).toISOString();
    const series = async (appId: string) => {
      const response = await fetch(
        `${TEST_ORIGIN}/api/apps/${appId}/metrics/series?metric=duration&from=${from}&to=${to}`,
        { headers },
      );
      return {
        status: response.status,
        body:
          response.status === 200
            ? ((await response.json()) as SeriesBody)
            : ({} as SeriesBody),
      };
    };

    // The owned app is readable, and only its samples come back.
    const owned200 = await series(owned.appId);
    expect(owned200.status).toBe(200);
    expect(owned200.body.points).toHaveLength(1);
    expect(owned200.body.points[0]!.mean).toBe(100);

    // Another project's app is not.
    expect((await series(other.appId)).status).toBe(404);
  }, 20000);
});
