import { chInsert, chQuery } from "../client";
import { raw, mergeParams, where, type Fragment } from "../params";
import { chLimit } from "../cursor";
import { metrics, type MetricSample } from "../schema/metrics";
import { toIsoTimestamp } from "../time";
import type { MetricSummary } from "shared/metric-cards";

interface MetricReadFilter {
  metric: string;
  projectId?: string;
  appIds?: string[];
  dimension?: string;
  from: string;
  to?: string;
}

interface MetricSeriesPoint {
  dimension: string;
  bucketStart: string;
  count: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
}

interface MetricBreakdownRow {
  dimension: string;
  count: number;
  mean: number;
  p50: number;
  p75: number;
  p95: number;
  p99: number;
}

function metricsWhere(filter: MetricReadFilter): Fragment {
  return where([
    raw(`metric = {metric:String}`, { metric: filter.metric }),
    raw(`receivedAt >= parseDateTime64BestEffort({from:String}, 3)`, {
      from: filter.from,
    }),
    filter.to
      ? raw(`receivedAt <= parseDateTime64BestEffort({to:String}, 3)`, {
          to: filter.to,
        })
      : undefined,
    filter.projectId
      ? raw(`projectId = {projectId:String}`, { projectId: filter.projectId })
      : undefined,
    filter.appIds && filter.appIds.length > 0
      ? raw(`appId IN {appIds:Array(String)}`, { appIds: filter.appIds })
      : undefined,
    filter.dimension !== undefined
      ? raw(`dimension = {dimension:String}`, { dimension: filter.dimension })
      : undefined,
  ]);
}

export const metricsDAO = {
  // `top` splits the series per dimension, for the `top` dimensions ranked
  // as `breakdown` ranks them; otherwise every point has dimension "".
  async series(
    options: MetricReadFilter & { stepSeconds: number; top?: number },
  ): Promise<MetricSeriesPoint[]> {
    const filters = metricsWhere(options);
    const rows = await chQuery<{
      key: string;
      bucketStart: string;
      count: string | number;
      mean: number;
      p50: number;
      p95: number;
      p99: number;
    }>(
      raw(
        `SELECT ${options.top ? "dimension" : "''"} AS key,
                toStartOfInterval(receivedAt, INTERVAL {stepSeconds:UInt32} SECOND) AS bucketStart,
                count() AS count,
                avg(value) AS mean,
                quantile(0.5)(value) AS p50,
                quantile(0.95)(value) AS p95,
                quantile(0.99)(value) AS p99
           FROM ${metrics.qualifiedName} FINAL
           ${filters.sql}
           ${
             options.top
               ? `AND dimension IN (
                    SELECT dimension FROM ${metrics.qualifiedName} FINAL
                    ${filters.sql}
                    GROUP BY dimension
                    ORDER BY count() DESC, dimension ASC
                    LIMIT {top:UInt32})`
               : ""
           }
          GROUP BY key, bucketStart
          ORDER BY key ASC, bucketStart ASC`,
        mergeParams([
          filters.params,
          { stepSeconds: options.stepSeconds, top: options.top ?? 0 },
        ]),
      ),
    );
    return rows.map((row) => ({
      dimension: row.key,
      bucketStart: toIsoTimestamp(row.bucketStart),
      count: Number(row.count),
      mean: Number(row.mean),
      p50: Number(row.p50),
      p95: Number(row.p95),
      p99: Number(row.p99),
    }));
  },

  async breakdown(
    options: MetricReadFilter & { limit: number },
  ): Promise<MetricBreakdownRow[]> {
    const filters = metricsWhere(options);
    return (
      await chQuery<{
        key: string;
        count: string | number;
        mean: number;
        p50: number;
        p75: number;
        p95: number;
        p99: number;
      }>(
        raw(
          `SELECT dimension AS key,
                count() AS count,
                avg(value) AS mean,
                quantile(0.5)(value) AS p50,
                quantile(0.75)(value) AS p75,
                quantile(0.95)(value) AS p95,
                quantile(0.99)(value) AS p99
           FROM ${metrics.qualifiedName} FINAL
           ${filters.sql}
          GROUP BY key
          ORDER BY count DESC, key ASC
          LIMIT {limit:UInt32}`,
          mergeParams([filters.params, { limit: options.limit }]),
        ),
      )
    ).map((row) => ({
      dimension: row.key,
      count: Number(row.count),
      mean: Number(row.mean),
      p50: Number(row.p50),
      p75: Number(row.p75),
      p95: Number(row.p95),
      p99: Number(row.p99),
    }));
  },

  // Every summary of each requested (metric, dimension) pair in one read; a
  // null dimension covers all of the metric's dimensions. A pair without
  // samples has no row. `latest` sums the values at the pair's last
  // `receivedAt` (one scrape of every series); `increase` sums, per series,
  // the rises between consecutive samples, a drop being a counter reset.
  async summary(options: {
    projectId: string;
    appId: string;
    cards: { metric: string; dimension: string | null }[];
    from: string;
    to: string;
  }): Promise<MetricSummary[]> {
    // Two cards on one pair would match every sample twice: one pair each.
    const pairs = [
      ...new Map(
        options.cards.map((card) => [
          JSON.stringify([card.metric, card.dimension]),
          card,
        ]),
      ).values(),
    ];
    const rows = await chQuery<{
      metric: string;
      dimension: string;
      everyDimension: number;
      count: string | number;
      mean: number;
      p50: number;
      p75: number;
      p95: number;
      p99: number;
      latest: number;
      increase: number;
    }>(
      raw(
        `SELECT pair.1 AS metric, pair.2 AS dimension, pair.3 AS everyDimension,
                count() AS count,
                avg(value) AS mean,
                quantile(0.5)(value) AS p50,
                quantile(0.75)(value) AS p75,
                quantile(0.95)(value) AS p95,
                quantile(0.99)(value) AS p99,
                sumIf(value, receivedAt = lastAt) AS latest,
                sum(step) AS increase
           FROM (
             SELECT pair, value, receivedAt,
                    max(receivedAt) OVER (PARTITION BY pair) AS lastAt,
                    if(row_number() OVER series = 1, 0,
                       if(value >= lagInFrame(value) OVER series,
                          value - lagInFrame(value) OVER series,
                          value)) AS step
               FROM (
                 SELECT metric, dimension, value, receivedAt
                   FROM ${metrics.qualifiedName} FINAL
                  WHERE projectId = {projectId:String}
                    AND appId = {appId:String}
                    AND metric IN {metrics:Array(String)}
                    AND receivedAt >= parseDateTime64BestEffort({from:String}, 3)
                    AND receivedAt <= parseDateTime64BestEffort({to:String}, 3)
               )
              ARRAY JOIN arrayFilter(
                p -> p.1 = metric AND (p.3 = 1 OR p.2 = dimension),
                arrayZip({pairMetrics:Array(String)}, {pairDimensions:Array(String)}, {pairEvery:Array(UInt8)})
              ) AS pair
             WINDOW series AS (PARTITION BY pair, dimension ORDER BY receivedAt
                               ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
           )
          GROUP BY pair`,
        {
          projectId: options.projectId,
          appId: options.appId,
          from: options.from,
          to: options.to,
          metrics: [...new Set(pairs.map((pair) => pair.metric))],
          pairMetrics: pairs.map((pair) => pair.metric),
          pairDimensions: pairs.map((pair) => pair.dimension ?? ""),
          pairEvery: pairs.map((pair) => (pair.dimension === null ? 1 : 0)),
        },
      ),
    );
    return rows.map((row) => ({
      metric: row.metric,
      dimension: Number(row.everyDimension) === 1 ? null : row.dimension,
      count: Number(row.count),
      mean: Number(row.mean),
      p50: Number(row.p50),
      p75: Number(row.p75),
      p95: Number(row.p95),
      p99: Number(row.p99),
      latest: Number(row.latest),
      increase: Number(row.increase),
    }));
  },

  // `projectId` is the sort-key prefix: the alert sweep runs these every
  // minute per app, so they must not scan every project's parts.
  async count(options: {
    projectId: string;
    appId: string;
    metric: string;
    since: string;
  }): Promise<number> {
    const filters = metricsWhere({
      ...options,
      appIds: [options.appId],
      from: options.since,
    });
    const [row] = await chQuery<{ total: string | number }>(
      raw(
        `SELECT count() AS total FROM ${metrics.qualifiedName} FINAL ${filters.sql}`,
        filters.params,
      ),
    );
    return Number(row?.total ?? 0);
  },

  async quantile(options: {
    projectId: string;
    appId: string;
    metric: string;
    quantile: number;
    since: string;
  }): Promise<number | null> {
    const filters = metricsWhere({
      ...options,
      appIds: [options.appId],
      from: options.since,
    });
    const [row] = await chQuery<{ value: number }>(
      raw(
        `SELECT quantile({q:Float64})(value) AS value
           FROM ${metrics.qualifiedName} FINAL
           ${filters.sql}`,
        mergeParams([filters.params, { q: options.quantile / 100 }]),
      ),
    );
    // No samples is NaN, which the JSON output sends as null: keep it null,
    // not 0, so "below N" never fires on silence.
    const value = row?.value == null ? NaN : Number(row.value);
    return Number.isFinite(value) ? value : null;
  },

  // `projectId` is the sort-key prefix: without it the read scans every
  // project's parts. No FINAL: redelivered rows do not change the distinct
  // names, and FINAL would merge the app's whole history on every page.
  async listMeasurements(options: {
    projectId: string;
    appId: string;
    cursor?: string;
    limit?: number;
  }): Promise<string[]> {
    return (
      await chQuery<{ metric: string }>(
        raw(
          `SELECT DISTINCT metric
           FROM ${metrics.qualifiedName}
          WHERE projectId = {projectId:String}
            AND appId = {appId:String}
            AND metric > {cursor:String}
            AND metric NOT IN ('event_count', 'error_count', 'fatal_count', 'failure_rate', 'session_total', 'session_crashed')
          ORDER BY metric ASC
          LIMIT {limit:UInt32}`,
          {
            projectId: options.projectId,
            appId: options.appId,
            cursor: options.cursor ?? "",
            limit: chLimit(options.limit),
          },
        ),
      )
    ).map((row) => row.metric);
  },

  insert: (samples: readonly MetricSample[]): Promise<void> =>
    chInsert(
      metrics,
      samples.map((sample) => ({
        ...sample,
        tags: JSON.stringify(sample.tags),
      })),
    ),
};
