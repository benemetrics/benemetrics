import { useCallback, useEffect, useRef, useState } from "react";
import { api, getToken } from "@/lib/api";
import { subscribeSubject } from "@/lib/live-events";

const WINDOW_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export interface PerfBreakdownRow {
  dimension: string;
  count: number;
  mean: number;
  p50: number;
  p75: number;
  p95: number;
  p99: number;
}

interface SeriesPoint {
  dimension: string;
  bucketStart: string;
  count: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
}

export interface PerformanceTransaction {
  name: string;
  throughput: number;
  p50: number;
  p95: number;
  p99: number;
  failureRate: number | null;
  /** Hourly p95/p50 over the window; null where the hour had no samples. */
  series: (number | null)[];
  p50Series: (number | null)[];
}

export interface PerformanceVitals {
  lcp: number | null;
  inp: number | null;
  cls: number | null;
}

async function fetchBreakdown(
  appId: string,
  metric: string,
  from: string,
  to: string,
  signal: AbortSignal,
  total = false,
): Promise<PerfBreakdownRow[]> {
  const params = new URLSearchParams({
    metric,
    appId,
    from,
    to,
    limit: "100",
    total: String(total),
  });
  const response = await api.get<{ data: PerfBreakdownRow[] }>(
    `/api/metrics/breakdown?${params.toString()}`,
    signal,
  );
  return response.data;
}

// Hourly duration points for the top 100 transactions, ranked as the
// duration breakdown ranks them.
async function fetchTransactionSeries(
  appId: string,
  from: string,
  to: string,
  signal: AbortSignal,
): Promise<SeriesPoint[]> {
  const params = new URLSearchParams({
    metric: "duration",
    appId,
    from,
    to,
    stepSeconds: "3600",
    top: "100",
  });
  const response = await api.get<{ points: SeriesPoint[] }>(
    `/api/metrics/series?${params.toString()}`,
    signal,
  );
  return response.points;
}

async function fetchVitalP75(
  appId: string,
  metric: string,
  from: string,
  to: string,
  signal: AbortSignal,
): Promise<number | null> {
  const [row] = await fetchBreakdown(appId, metric, from, to, signal, true);
  return row && row.count > 0 ? row.p75 : null;
}

export function useAppPerformance(appId: string | undefined) {
  const [transactions, setTransactions] = useState<PerformanceTransaction[]>([]);
  const [vitals, setVitals] = useState<PerformanceVitals>({
    lcp: null,
    inp: null,
    cls: null,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const loadedApp = useRef<string | null>(null);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    if (!appId) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let alive = true;
    if (loadedApp.current !== appId) {
      loadedApp.current = appId;
      setLoading(true);
    }
    setError(null);
    const to = new Date();
    const fromIso = new Date(to.getTime() - WINDOW_MS).toISOString();
    const toIso = to.toISOString();

    void (async () => {
      try {
        // `failure_rate` has one sample per timed transaction, like
        // `duration`, so both breakdowns rank the same transactions.
        const [duration, failures, points, lcp, inp, cls] = await Promise.all([
          fetchBreakdown(appId, "duration", fromIso, toIso, controller.signal),
          fetchBreakdown(appId, "failure_rate", fromIso, toIso, controller.signal),
          // The charts are secondary: a failed series read leaves them empty
          // instead of failing the table and the vitals.
          fetchTransactionSeries(appId, fromIso, toIso, controller.signal).catch(
            (): SeriesPoint[] => [],
          ),
          fetchVitalP75(appId, "lcp", fromIso, toIso, controller.signal),
          fetchVitalP75(appId, "inp", fromIso, toIso, controller.signal),
          fetchVitalP75(appId, "cls", fromIso, toIso, controller.signal),
        ]);
        const rows = duration.filter((row) => row.dimension.length > 0);
        const failureByDimension = new Map(failures.map((row) => [row.dimension, row.mean]));
        // Every hour of the window gets a slot, so an hour without samples
        // is a gap rather than a shift of the time axis.
        const firstHour = Math.floor((to.getTime() - WINDOW_MS) / HOUR_MS);
        const hours = Math.floor(to.getTime() / HOUR_MS) - firstHour + 1;
        const seriesByDimension = new Map<string, SeriesPoint[]>();
        for (const point of points) {
          const list = seriesByDimension.get(point.dimension) ?? [];
          list.push(point);
          seriesByDimension.set(point.dimension, list);
        }
        const hourly = (dimension: string, pick: (point: SeriesPoint) => number) => {
          const slots: (number | null)[] = Array(hours).fill(null);
          for (const point of seriesByDimension.get(dimension) ?? []) {
            const slot = Math.floor(Date.parse(point.bucketStart) / HOUR_MS) - firstHour;
            if (slot >= 0 && slot < hours) slots[slot] = Math.round(pick(point));
          }
          return slots;
        };
        if (!alive) return;

        const mapped: PerformanceTransaction[] = rows.map((row) => {
          const failureRate = failureByDimension.get(row.dimension);
          return {
            name: row.dimension,
            throughput: Number((row.count / (WINDOW_MS / 60_000)).toPrecision(2)),
            p50: Math.round(row.p50),
            p95: Math.round(row.p95),
            p99: Math.round(row.p99),
            failureRate: failureRate === undefined ? null : Math.round(failureRate * 10_000) / 100,
            series: hourly(row.dimension, (point) => point.p95),
            p50Series: hourly(row.dimension, (point) => point.p50),
          };
        });
        mapped.sort((a, b) => b.throughput - a.throughput || b.p95 - a.p95);
        setTransactions(mapped);
        setVitals({
          lcp: lcp === null ? null : Math.round((lcp / 1000) * 100) / 100,
          inp: inp === null ? null : Math.round(inp),
          cls: cls === null ? null : Math.round(cls * 100) / 100,
        });
      } catch (cause) {
        if (!alive || controller.signal.aborted) return;
        setTransactions([]);
        setError(cause instanceof Error ? cause.message : "Failed to load performance metrics.");
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
      controller.abort();
    };
  }, [appId, reloadKey]);

  return { transactions, vitals, loading, error, reload };
}

export function useLiveMetrics(
  projectId: string | undefined,
  appId: string | undefined,
  onRefetch: () => void,
): boolean {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!projectId || !appId) {
      setConnected(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const close = subscribeSubject(
      `benemetrics.metrics.${projectId}.${appId}`,
      {
        onStatus: (status) => setConnected(status === "connected"),
        // Throttled, not debounced: under steady traffic a debounce would
        // keep postponing the refetch forever.
        onMessage: () => {
          if (timer) return;
          timer = setTimeout(() => {
            timer = null;
            onRefetch();
          }, 2000);
        },
      },
      { getAuthToken: () => getToken() },
    );
    return () => {
      if (timer) clearTimeout(timer);
      close();
    };
  }, [projectId, appId, onRefetch]);

  return connected;
}
