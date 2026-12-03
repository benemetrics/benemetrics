import { Elysia, status, ElysiaCustomStatusResponse } from "elysia";
import { type as arktype } from "arktype";
import { metricsDAO } from "clickhouse";
import { assertAccess, permissions } from "../auth";
import { appProject } from "./apps";
import type { Access } from "db/dao/permissions/access";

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
};

const MAX_STEP_SECONDS = 24 * 60 * 60;
// A series read is not paginated: its bucket count (window / step, times the
// `top` dimensions) is capped instead, which also bounds ClickHouse's memory.
const MAX_SERIES_BUCKETS = 10_000;
const MAX_BREAKDOWN_LIMIT = 100;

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
  projectId: "string.uuid?",
  appId: "string.uuid?",
  dimension: "string?",
  from: "string.date.iso?",
  to: "string.date.iso?",
} as const;

async function resolveMetricScope(
  request: Request,
  query: { projectId?: string; appId?: string },
  perms: Access | null,
): Promise<{ projectIds?: string[]; appIds?: string[] }> {
  if (query.appId) {
    const { projectId } = await appProject({ params: { appId: query.appId } });
    assertAccess({ request, perms, projectId });
    return { projectIds: [projectId], appIds: [query.appId] };
  }
  if (query.projectId) {
    assertAccess({ request, perms, projectId: query.projectId });
    return { projectIds: [query.projectId] };
  }
  return perms ? { projectIds: Object.keys(perms) } : {};
}

export const metricsRoutes = new Elysia({ prefix: "/metrics" })
  .resolve(permissions)
  .get(
    "/series",
    async ({ query, perms, request }) => {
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
          ...(await resolveMetricScope(request, query, perms)),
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
    "/breakdown",
    async ({ query, perms, request }) => {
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
        ...(await resolveMetricScope(request, query, perms)),
        ...(query.dimension ? { dimension: query.dimension } : {}),
        from,
        to,
        limit,
        total: query.total === "true",
      });
      return { data };
    },
    {
      query: arktype({
        ...readQuery,
        limit: "string.integer.parse?",
        total: "'true' | 'false'?",
      }),
    },
  );
