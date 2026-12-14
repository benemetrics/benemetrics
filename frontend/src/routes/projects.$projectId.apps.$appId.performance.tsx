import { useEffect, useRef, useState } from "react";
import { useOutletContext } from "react-router-dom";
import type { AppOutlet } from "@/hooks/use-apps";
import { Btn, Pill, Stat } from "@/components/ui-kit";
import { cn } from "@/lib/utils";
import { useAppPerformance } from "@/hooks/use-performance";
import { useLive } from "@/hooks/use-live";

function LatencyChart({ p95, p50 }: { p95: (number | null)[]; p50: (number | null)[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const peak = Math.max(...p95.filter((v) => v !== null), 1) * 1.05;
  const step = 10 ** Math.floor(Math.log10(peak));
  const max = Math.ceil(peak / step) * step;
  const n = p95.length;
  const x = (i: number) => (n <= 1 ? 50 : (i / (n - 1)) * 100);
  const y = (v: number) => 100 - (v / max) * 100;
  const line = (d: (number | null)[]) =>
    d.flatMap((v, i) => (v === null ? [] : [`${x(i)},${y(v)}`])).join(" ");
  const first = p95.findIndex((v) => v !== null);
  const last = p95.length - 1 - [...p95].reverse().findIndex((v) => v !== null);
  const ms = (v: number | null | undefined) => (v == null ? "—" : `${v}ms`);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  const hourLabel = (i: number) => (i === n - 1 ? "now" : `-${n - 1 - i}h`);
  return (
    <div className="mt-3">
      <div className="mb-2 flex gap-4 font-mono text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <span className="h-0.5 w-3 bg-primary" />
          p95
        </span>
        <span className="flex items-center gap-1">
          <span className="h-0.5 w-3 bg-muted-foreground" />
          p50
        </span>
      </div>
      <div className="flex gap-2">
        <div className="relative h-40 w-10 shrink-0 font-mono text-[10px] text-muted-foreground">
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: `${y(t)}%` }}>
              {t}ms
            </span>
          ))}
        </div>
        <div
          className="relative h-40 flex-1"
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setHover(
              Math.min(n - 1, Math.max(0, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))),
            );
          }}
        >
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 h-full w-full overflow-visible"
          >
            {ticks.map((t) => (
              <line
                key={t}
                x1={0}
                x2={100}
                y1={y(t)}
                y2={y(t)}
                vectorEffect="non-scaling-stroke"
                className="stroke-border"
                strokeDasharray={t ? "3 3" : undefined}
              />
            ))}
            {first >= 0 && (
              <polygon
                points={`${x(first)},100 ${line(p95)} ${x(last)},100`}
                className="fill-primary/10"
              />
            )}
            <polyline
              points={line(p50)}
              fill="none"
              vectorEffect="non-scaling-stroke"
              className="stroke-muted-foreground"
              strokeWidth={1.5}
            />
            <polyline
              points={line(p95)}
              fill="none"
              vectorEffect="non-scaling-stroke"
              className="stroke-primary"
              strokeWidth={2}
            />
            {hover !== null && (
              <line
                x1={x(hover)}
                x2={x(hover)}
                y1={0}
                y2={100}
                vectorEffect="non-scaling-stroke"
                className="stroke-foreground/30"
              />
            )}
          </svg>
          {hover !== null && (
            <div
              className="pointer-events-none absolute top-0 z-10 rounded-md border bg-card px-2 py-1 font-mono text-[11px] shadow-sm"
              style={{
                left: `${x(hover)}%`,
                transform: `translateX(${hover > n / 2 ? "-105%" : "5%"})`,
              }}
            >
              <div className="text-muted-foreground">{hourLabel(hover)}</div>
              <div className="text-primary">p95 {ms(p95[hover])}</div>
              <div>p50 {ms(p50[hover])}</div>
            </div>
          )}
        </div>
      </div>
      <div className="ml-12 mt-1 flex justify-between font-mono text-[10px] text-muted-foreground">
        {[0, Math.floor((n - 1) / 3), Math.floor(((n - 1) * 2) / 3), n - 1].map((i, position) => (
          <span key={position}>{hourLabel(i)}</span>
        ))}
      </div>
    </div>
  );
}

export default function PerformancePage() {
  const { app } = useOutletContext<AppOutlet>();
  const { transactions, vitals, loading, error, reload } = useAppPerformance(app.id);
  // New events reload the page, throttled rather than debounced: under steady
  // traffic a debounce would keep postponing the reload forever.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const live = useLive(`/api/apps/${app.id}/events/live`, () => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      reload();
    }, 2000);
  });
  const [selected, setSelected] = useState<string | null>(null);

  if (loading) {
    return (
      <div className="panel p-6 text-sm text-muted-foreground">Loading performance metrics…</div>
    );
  }
  if (error) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{error}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }

  const tx = transactions.find((t) => t.name === selected) ?? transactions[0];
  if (!tx) {
    return (
      <p className="panel p-6 text-center text-sm text-muted-foreground">
        No transaction metrics in the last 24 hours.
      </p>
    );
  }

  const vital = (v: number | null, good: number, poor: number) =>
    v === null
      ? "text-muted-foreground"
      : v <= good
        ? "text-success"
        : v <= poor
          ? "text-warning"
          : "text-destructive";

  return (
    <div className="space-y-6">
      <title>{`${app.name} · Performance — benemetrics`}</title>
      {live && (
        <div className="flex items-center justify-end">
          <Pill tone="primary">live</Pill>
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat
          label="LCP"
          value={
            <span className={vital(vitals.lcp, 2.5, 4)}>
              {vitals.lcp === null ? "—" : `${vitals.lcp}s`}
            </span>
          }
          hint="Largest paint"
        />
        <Stat
          label="INP"
          value={
            <span className={vital(vitals.inp, 200, 500)}>
              {vitals.inp === null ? "—" : `${vitals.inp}ms`}
            </span>
          }
          hint="Interaction delay"
        />
        <Stat
          label="CLS"
          value={
            <span className={vital(vitals.cls, 0.1, 0.25)}>
              {vitals.cls === null ? "—" : vitals.cls}
            </span>
          }
          hint="Layout shift"
        />
      </div>

      <section className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="panel overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="border-b text-left font-mono text-[11px] uppercase text-muted-foreground">
              <tr>
                <th className="p-3 font-normal">Transaction</th>
                <th className="font-normal">tpm</th>
                <th className="font-normal">p50</th>
                <th className="font-normal">p95</th>
                <th className="pr-3 font-normal">fail</th>
              </tr>
            </thead>
            <tbody className="font-mono text-xs">
              {transactions.map((t) => (
                <tr
                  key={t.name}
                  onClick={() => setSelected(t.name)}
                  className={cn(
                    "cursor-pointer border-b last:border-0 hover:bg-muted/60",
                    t === tx && "bg-accent",
                  )}
                >
                  <td className="p-3 font-sans text-sm font-medium">{t.name}</td>
                  <td>{t.throughput}</td>
                  <td>{t.p50}ms</td>
                  <td className={cn(t.p95 > 1000 && "text-destructive")}>{t.p95}ms</td>
                  <td
                    className={cn(
                      t.failureRate !== null && t.failureRate > 2 && "text-destructive",
                    )}
                  >
                    {t.failureRate === null ? "—" : `${t.failureRate}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="panel p-4">
          <div className="font-mono text-[11px] uppercase text-muted-foreground">
            Response time · last 24h, hourly
          </div>
          <div className="mt-1 font-semibold">{tx.name}</div>
          <p className="text-xs text-muted-foreground">
            How long requests took. p50 = typical user, p95 = slowest 5%. Pick a row to compare.
          </p>
          <LatencyChart p95={tx.series} p50={tx.p50Series} />
          <div className="flex justify-between font-mono text-[11px] text-muted-foreground">
            <span>p50 {tx.p50}ms</span>
            <span>p95 {tx.p95}ms</span>
            <span>p99 {tx.p99}ms</span>
          </div>
        </div>
      </section>
    </div>
  );
}
