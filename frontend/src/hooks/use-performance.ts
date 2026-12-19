import { useResource } from "@/hooks/use-resource";
import { abortable, call, client, type Data } from "@/lib/client";

const WINDOW_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const metrics = (appId: string) => client.api.apps({ appId }).metrics;

type PerfBreakdownRow = Data<ReturnType<typeof metrics>["breakdown"]["get"]>["data"][number];

type SeriesPoint = Data<ReturnType<typeof metrics>["series"]["get"]>["points"][number];

export interface PerformanceTransaction {
  name: string;
  throughput: number;
  p50: number;
  p95: number;
  p99: number;
  failureRate: number | null;
}

export interface TransactionSeries {
  p95: (number | null)[];
  p50: (number | null)[];
}

async function fetchBreakdown(
  appId: string,
  metric: string,
  from: string,
  to: string,
  signal: AbortSignal,
): Promise<PerfBreakdownRow[]> {
  const response = await call(
    metrics(appId).breakdown.get({
      query: { metric, from, to, limit: "100" },
      ...abortable(signal),
    }),
  );
  return response.data;
}

async function fetchTransactionSeries(
  appId: string,
  from: string,
  to: string,
  signal: AbortSignal,
): Promise<SeriesPoint[]> {
  const response = await call(
    metrics(appId).series.get({
      query: { metric: "duration", from, to, stepSeconds: "3600", top: "100" },
      ...abortable(signal),
    }),
  );
  return response.points;
}

const windowOf = () => {
  const to = new Date();
  return {
    at: to.getTime(),
    from: new Date(to.getTime() - WINDOW_MS).toISOString(),
    to: to.toISOString(),
  };
};

export function useTransactions(appId: string, tick: number) {
  return useResource(
    async (signal) => {
      const { from, to } = windowOf();
      const [duration, failures] = await Promise.all([
        fetchBreakdown(appId, "duration", from, to, signal),
        fetchBreakdown(appId, "failure_rate", from, to, signal),
      ]);
      const failureByDimension = new Map(failures.map((row) => [row.dimension, row.mean]));
      return duration
        .filter((row) => row.dimension.length > 0)
        .map((row): PerformanceTransaction => {
          const failureRate = failureByDimension.get(row.dimension);
          return {
            name: row.dimension,
            throughput: Number((row.count / (WINDOW_MS / 60_000)).toPrecision(2)),
            p50: Math.round(row.p50),
            p95: Math.round(row.p95),
            p99: Math.round(row.p99),
            failureRate: failureRate === undefined ? null : Math.round(failureRate * 10_000) / 100,
          };
        })
        .sort((a, b) => b.throughput - a.throughput || b.p95 - a.p95);
    },
    [appId, tick],
    { fallbackError: "Failed to load performance metrics." },
  );
}

export function useTransactionSeries(appId: string, tick: number) {
  return useResource(
    async (signal) => {
      const { at, from, to } = windowOf();
      const points = await fetchTransactionSeries(appId, from, to, signal);
      const firstHour = Math.floor((at - WINDOW_MS) / HOUR_MS);
      const hours = Math.floor(at / HOUR_MS) - firstHour + 1;
      const byName = new Map<string, TransactionSeries>();
      for (const point of points) {
        const series = byName.get(point.dimension) ?? {
          p95: Array<number | null>(hours).fill(null),
          p50: Array<number | null>(hours).fill(null),
        };
        const slot = Math.floor(Date.parse(point.bucketStart) / HOUR_MS) - firstHour;
        if (slot >= 0 && slot < hours) {
          series.p95[slot] = Math.round(point.p95);
          series.p50[slot] = Math.round(point.p50);
        }
        byName.set(point.dimension, series);
      }
      return { byName, empty: { p95: Array<number | null>(hours).fill(null), p50: Array<number | null>(hours).fill(null) } };
    },
    [appId, tick],
    { fallbackError: "Failed to load the response times." },
  );
}
