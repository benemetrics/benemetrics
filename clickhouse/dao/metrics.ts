import { chInsert, chQuery } from "../client";
import { raw, mergeParams, where, type Fragment } from "../params";
import { chLimit } from "../cursor";
import { metrics, type MetricSample } from "../schema/metrics";
import { toIsoTimestamp } from "../time";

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
    options: MetricReadFilter & { limit: number; total?: boolean },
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
          `SELECT ${options.total ? "''" : "dimension"} AS key,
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

  // The app's measurement names starting with `prefix`, in name order, a
  // page at a time. `projectId` is the sort-key prefix: without it the read
  // scans every project's parts. GROUP BY without FINAL reads the `releases`
  // projection (0014: a row per metric and dimension), not every sample;
  // duplicates cannot change a set of names.
  async listMeasurements(options: {
    projectId: string;
    appId: string;
    prefix?: string;
    cursor?: string;
    limit?: number;
  }): Promise<string[]> {
    return (
      await chQuery<{ metric: string }>(
        raw(
          `SELECT metric
           FROM ${metrics.qualifiedName}
          WHERE projectId = {projectId:String}
            AND appId = {appId:String}
            AND metric > {cursor:String}
            AND startsWith(metric, {prefix:String})
            AND metric NOT IN ('event_count', 'error_count', 'fatal_count', 'failure_rate', 'session_total', 'session_crashed', 'session_started_unique', 'session_crashed_unique')
          GROUP BY metric
          ORDER BY metric ASC
          LIMIT {limit:UInt32}`,
          {
            projectId: options.projectId,
            appId: options.appId,
            prefix: options.prefix ?? "",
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
