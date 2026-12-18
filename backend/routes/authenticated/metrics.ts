import { Elysia, status, ElysiaCustomStatusResponse } from "elysia";
import { type as arktype } from "arktype";
import { metricsDAO } from "clickhouse";
import type { AppScoped } from "./apps";

const METRIC_UNITS: Record<string, "millisecond" | "ratio" | "count"> = {
  lcp: "millisecond",
  inp: "millisecond",
  cls: "ratio",
  fcp: "millisecond",
  ttfb: "millisecond",
  "ttfb.requesttime": "millisecond",
  fp: "millisecond",
  fid: "millisecond",
  app_start_cold: "millisecond",
  app_start_warm: "millisecond",
  time_to_initial_display: "millisecond",
  time_to_full_display: "millisecond",
  stall_total_time: "millisecond",
  stall_longest_time: "millisecond",
  stall_count: "count",
  frames_total: "count",
  frames_slow: "count",
  frames_frozen: "count",
  frames_slow_rate: "ratio",
  frames_frozen_rate: "ratio",
  stall_percentage: "ratio",
  event_count: "count",
  error_count: "count",
  fatal_count: "count",
  duration: "millisecond",
  failure_rate: "ratio",
  llm_latency: "millisecond",
  llm_tokens: "count",
};

const MAX_STEP_SECONDS = 24 * 60 * 60;
// A series read is not paginated: its bucket count (window / step, times the
// `top` dimensions) is capped instead, which also bounds ClickHouse's memory.
const MAX_SERIES_BUCKETS = 10_000;
const MAX_BREAKDOWN_LIMIT = 100;
const MAX_STATS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function autoStepSeconds(windowMs: number): number {
  if (windowMs <= 6 * 60 * 60 * 1000) return 60;
  if (windowMs <= 48 * 60 * 60 * 1000) return 300;
  return 3600;
}

function resolveRange(
  query: { from?: string; to?: string },
  defaultWindowMs = 6 * 60 * 60 * 1000,
) {
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from
    ? new Date(query.from)
    : new Date(to.getTime() - defaultWindowMs);
  if (from.getTime() > to.getTime()) {
    return status(400, { error: '"from" must not be after "to"' });
  }
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    windowMs: to.getTime() - from.getTime(),
  };
}

const readQuery = {
  metric: "string",
  dimension: "string?",
  from: "string.date.iso?",
  to: "string.date.iso?",
} as const;

export const metricsRoutes = new Elysia<"/metrics", AppScoped>({
  prefix: "/metrics",
})
  .get(
    "/series",
    async ({ query, app }) => {
      const range = resolveRange(query);
      if (range instanceof ElysiaCustomStatusResponse) return range;
      const { from, to, windowMs } = range;
      const stepSeconds = query.stepSeconds ?? autoStepSeconds(windowMs);
      if (stepSeconds < 1 || stepSeconds > MAX_STEP_SECONDS)
        return status(400, {
          error: `"stepSeconds" must be between 1 and ${MAX_STEP_SECONDS}`,
        });
      const top = query.top ?? 1;
      if (top < 1 || top > MAX_BREAKDOWN_LIMIT)
        return status(400, {
          error: `"top" must be between 1 and ${MAX_BREAKDOWN_LIMIT}`,
        });
      if ((windowMs / 1000 / stepSeconds) * top > MAX_SERIES_BUCKETS)
        return status(400, {
          error: `The read spans more than ${MAX_SERIES_BUCKETS} buckets; raise "stepSeconds", narrow the range or lower "top"`,
        });
      return {
        metric: query.metric,
        unit: METRIC_UNITS[query.metric] ?? "none",
        points: await metricsDAO.series({
          metric: query.metric,
          projectId: app.projectId,
          appIds: [app.id],
          ...(query.dimension ? { dimension: query.dimension } : {}),
          from,
          to,
          stepSeconds,
          top: query.top,
        }),
      };
    },
    {
      query: arktype({
        ...readQuery,
        stepSeconds: "string.integer.parse?",
        top: "string.integer.parse?",
      }),
    },
  )
  .get(
    "/stats",
    async ({ query, app }) => {
      const range = resolveRange(query);
      if (range instanceof ElysiaCustomStatusResponse) return range;
      if (range.windowMs > MAX_STATS_WINDOW_MS)
        return status(400, { error: "The window must not exceed 7 days" });
      return {
        data:
          (await metricsDAO.stats({
            metric: query.metric,
            projectId: app.projectId,
            appIds: [app.id],
            ...(query.dimension !== undefined && {
              dimension: query.dimension,
            }),
            from: range.from,
            to: range.to,
          })) ?? null,
      };
    },
    {
      query: arktype({
        metric: "0 < string <= 200",
        "dimension?": arktype("string | string[]")
          .pipe((dimension) =>
            typeof dimension === "string" ? dimension : dimension.join(","),
          )
          .to("string <= 200"),
        from: "string.date.iso?",
        to: "string.date.iso?",
      }),
    },
  )
  .get(
    "/breakdown",
    async ({ query, app }) => {
      const range = resolveRange(query);
      if (range instanceof ElysiaCustomStatusResponse) return range;
      const { from, to } = range;
      const limit = query.limit ?? 10;
      if (limit < 1 || limit > MAX_BREAKDOWN_LIMIT)
        return status(400, {
          error: `"limit" must be between 1 and ${MAX_BREAKDOWN_LIMIT}`,
        });
      const data = await metricsDAO.breakdown({
        metric: query.metric,
        projectId: app.projectId,
        appIds: [app.id],
        ...(query.dimension ? { dimension: query.dimension } : {}),
        from,
        to,
        limit,
      });
      return { data };
    },
    {
      query: arktype({
        ...readQuery,
        limit: "string.integer.parse?",
      }),
    },
  );
