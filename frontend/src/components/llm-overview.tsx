import { useState } from "react";
import { useOutletContext } from "react-router-dom";
import { compact } from "@/lib/data";
import { costBuckets, formatCost, formatMs } from "@/lib/llm";
import { timeAgoReal } from "@/lib/time";
import { Btn, Pill, Skeleton, Stat } from "@/components/ui-kit";
import { ExporterSnippet, ScoreSnippet } from "@/components/llm-connect";
import { ScorePills } from "@/components/llm-scores";
import { Link, useParams } from "@/components/app-link";
import type { AppOutlet } from "@/hooks/use-apps";
import {
  useLlmCalls,
  useLlmUsage,
  useScoreTrends,
  type LlmCall,
  type LlmFilters,
  type LlmGroup,
  type ScoreGroup,
} from "@/hooks/use-llm";

const windows = { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000, "30d": 2_592_000_000 } as const;

const groups = {
  model: "model",
  user: "userId",
  feature: "feature",
  source: "source",
  release: "release",
  environment: "environment",
} as const;

const select = "rounded-md border bg-background px-2 py-1.5 text-sm";

function CallRow({ call }: { call: LlmCall }) {
  const params = useParams();
  return (
    <Link
      to="/projects/$projectId/apps/$appId/llm/$traceId"
      params={{ ...params, traceId: call.traceId }}
      className="panel flex flex-wrap items-center gap-x-4 gap-y-1 p-3 text-sm hover:border-primary/40"
    >
      <Pill tone={call.status === "error" ? "destructive" : "muted"}>{call.kind}</Pill>
      <span className="min-w-0 break-all font-mono">{call.name}</span>
      <span className="text-muted-foreground">{call.model}</span>
      <ScorePills scores={call.scores} />
      <span className="ml-auto flex items-center gap-4 text-xs text-muted-foreground">
        <span>{compact(call.inputTokens + call.outputTokens)} tok</span>
        <span>{formatCost(call.costUsd)}</span>
        <span>{formatMs(call.latencyMs)}</span>
        <span>{timeAgoReal(call.startedAt)}</span>
      </span>
    </Link>
  );
}

export function LlmOverview() {
  const { app } = useOutletContext<AppOutlet>();
  const [window, setWindow] = useState<keyof typeof windows>("24h");
  const [from, setFrom] = useState(() => new Date(Date.now() - windows["24h"]).toISOString());
  const [groupBy, setGroupBy] = useState<Exclude<LlmGroup, "none" | "hour" | "day">>("model");
  const [pick, setPick] = useState<{ group: keyof typeof groups; value: string } | null>(null);
  const filters: LlmFilters = { from, ...(pick && { [groups[pick.group]]: pick.value }) };

  const totals = useLlmUsage(app.id, filters, "none");
  const usage = useLlmUsage(app.id, { from }, groupBy);
  const calls = useLlmCalls(app.id, filters);
  const costly = useLlmCalls(app.id, { ...filters, sort: "cost", limit: 5 });
  const [trendBy, setTrendBy] = useState<Exclude<ScoreGroup, "none">>("release");
  const trends = useScoreTrends(app.id, from, trendBy);
  const total = totals.data?.[0];
  const step = windows[window] <= windows["7d"] ? "hour" : "day";
  const series = useLlmUsage(app.id, filters, step);
  const buckets = series.data ? costBuckets(series.data, Date.parse(from), Date.now(), step) : null;
  const peak = Math.max(...(buckets ?? []).map((bucket) => bucket.costUsd), 0);

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Time window"
          className={select}
          value={window}
          onChange={(event) => {
            const next = event.target.value as keyof typeof windows;
            setWindow(next);
            setFrom(new Date(Date.now() - windows[next]).toISOString());
          }}
        >
          {Object.keys(windows).map((key) => (
            <option key={key} value={key}>
              Last {key}
            </option>
          ))}
        </select>
        {pick && (
          <button type="button" onClick={() => setPick(null)}>
            <Pill tone="primary">
              {pick.group}: {pick.value} ✕
            </Pill>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label="Calls" value={totals.loading ? "…" : compact(total?.calls ?? 0)} />
        <Stat
          label="Cost"
          value={totals.loading ? "…" : formatCost(total?.costUsd ?? null)}
          hint={total?.costUsd == null ? "no built-in price for these models" : undefined}
        />
        <Stat
          label="Tokens"
          value={totals.loading ? "…" : compact((total?.inputTokens ?? 0) + (total?.outputTokens ?? 0))}
          hint={total ? `${compact(total.inputTokens)} in · ${compact(total.outputTokens)} out` : undefined}
        />
      </div>
      {totals.error && (
        <p role="alert" className="text-sm text-destructive">
          {totals.error}
        </p>
      )}

      <section className="panel space-y-2 p-4">
        <div className="flex items-baseline justify-between">
          <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Cost per {step}</h2>
          {peak > 0 && <span className="font-mono text-[11px] text-muted-foreground">peak {formatCost(peak)}</span>}
        </div>
        {series.error ? (
          <p role="alert" className="text-sm text-destructive">
            {series.error}
          </p>
        ) : !buckets ? (
          <Skeleton className="h-32 w-full" />
        ) : peak === 0 ? (
          <p className="py-6 text-center font-mono text-sm text-muted-foreground">No priced calls in this window.</p>
        ) : (
          <div className="flex h-32 items-end gap-px">
            {buckets.map((bucket) => (
              <div
                key={bucket.key}
                role="img"
                aria-label={`${bucket.key}: ${formatCost(bucket.costUsd)} · ${bucket.calls} calls`}
                title={`${bucket.key}: ${formatCost(bucket.costUsd)} · ${bucket.calls} calls`}
                className="min-w-px flex-1 rounded-t-sm bg-primary/80 hover:bg-primary"
                style={{ height: `${Math.max((bucket.costUsd / peak) * 100, bucket.costUsd > 0 ? 2 : 0)}%` }}
              />
            ))}
          </div>
        )}
      </section>

      <section className="min-w-0 space-y-3">
        <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Most expensive calls</h2>
        {costly.error ? (
          <p role="alert" className="panel p-4 text-sm text-destructive">
            {costly.error}
          </p>
        ) : costly.loading || !costly.data ? (
          <Skeleton className="h-16 w-full" />
        ) : costly.data.length === 0 ? (
          <p className="panel p-6 text-center font-mono text-sm text-muted-foreground">No priced calls in this window.</p>
        ) : (
          <div className="space-y-2">
            {costly.data.map((call) => (
              <CallRow key={`${call.traceId}-${call.spanId}`} call={call} />
            ))}
          </div>
        )}
      </section>

      <section className="min-w-0 space-y-3">
        <div className="flex items-center gap-3">
          <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Usage by</h2>
          <select
            aria-label="Group usage by"
            className={select}
            value={groupBy}
            onChange={(event) => setGroupBy(event.target.value as Exclude<LlmGroup, "none" | "hour" | "day">)}
          >
            {Object.keys(groups).map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
        </div>
        {usage.error ? (
          <p role="alert" className="panel p-4 text-sm text-destructive">
            {usage.error}
          </p>
        ) : usage.loading || !usage.data ? (
          <p className="panel p-6 text-sm text-muted-foreground">Loading usage…</p>
        ) : usage.data.length === 0 ? (
          <div className="panel space-y-4 p-6">
            <p className="text-center font-mono text-sm text-muted-foreground">No model calls in this window.</p>
            <ExporterSnippet publicKey={app.publicKey} />
          </div>
        ) : (
          <div className="panel overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="p-2">{groupBy}</th>
                  <th className="p-2 text-right">Calls</th>
                  <th className="p-2 text-right">Tokens</th>
                  <th className="p-2 text-right">Cost</th>
                  <th className="p-2 text-right">p50</th>
                  <th className="p-2 text-right">p95</th>
                  <th className="p-2 text-right">Errors</th>
                </tr>
              </thead>
              <tbody>
                {usage.data.map((row) => (
                  <tr key={row.key} className="border-t">
                    <td className="p-2 font-mono">
                      <button
                        type="button"
                        className="hover:text-primary hover:underline"
                        onClick={() => setPick({ group: groupBy, value: row.key })}
                      >
                        {row.key || "—"}
                      </button>
                    </td>
                    <td className="p-2 text-right">{compact(row.calls)}</td>
                    <td className="p-2 text-right">{compact(row.inputTokens + row.outputTokens)}</td>
                    <td className="p-2 text-right">{formatCost(row.costUsd)}</td>
                    <td className="p-2 text-right">{formatMs(row.p50)}</td>
                    <td className="p-2 text-right">{formatMs(row.p95)}</td>
                    <td className="p-2 text-right">{row.errors}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="min-w-0 space-y-3">
        <div className="flex items-center gap-3">
          <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Scores by</h2>
          <select
            aria-label="Group scores by"
            className={select}
            value={trendBy}
            onChange={(event) => setTrendBy(event.target.value as Exclude<ScoreGroup, "none">)}
          >
            {["release", "day", "model", "feature"].map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
        </div>
        {trends.error ? (
          <p role="alert" className="panel p-4 text-sm text-destructive">
            {trends.error}
          </p>
        ) : trends.loading || !trends.data ? (
          <p className="panel p-6 text-sm text-muted-foreground">Loading scores…</p>
        ) : trends.data.length === 0 ? (
          <div className="panel space-y-4 p-6">
            <p className="text-center font-mono text-sm text-muted-foreground">No scores in this window.</p>
            <ScoreSnippet publicKey={app.publicKey} />
          </div>
        ) : (
          <div className="panel overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="p-2">{trendBy}</th>
                  <th className="p-2">Score</th>
                  <th className="p-2 text-right">Mean</th>
                  <th className="p-2 text-right">Scores</th>
                </tr>
              </thead>
              <tbody>
                {trends.data.map((row) => (
                  <tr key={`${row.key}-${row.name}`} className="border-t">
                    <td className="p-2 font-mono">{row.key || "—"}</td>
                    <td className="p-2">{row.name}</td>
                    <td className="p-2 text-right">{row.mean === null ? "—" : row.mean.toFixed(2)}</td>
                    <td className="p-2 text-right">{row.scores}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="min-w-0 space-y-3">
        <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Calls</h2>
        {calls.error ? (
          <p role="alert" className="panel p-4 text-sm text-destructive">
            {calls.error}
          </p>
        ) : calls.loading || !calls.data ? (
          <p className="panel p-6 text-sm text-muted-foreground">Loading calls…</p>
        ) : calls.data.length === 0 ? (
          <p className="panel p-6 text-center font-mono text-sm text-muted-foreground">No calls.</p>
        ) : (
          <div className="space-y-2">
            {calls.data.map((call) => (
              <CallRow key={`${call.traceId}-${call.spanId}`} call={call} />
            ))}
            {calls.moreError && (
              <p role="alert" className="text-sm text-destructive">
                {calls.moreError}
              </p>
            )}
            {calls.hasMore && (
              <Btn onClick={calls.loadMore} disabled={calls.loadingMore}>
                {calls.loadingMore ? "Loading…" : "Load more"}
              </Btn>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
