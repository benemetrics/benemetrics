import { useState } from "react";
import { useOutletContext } from "react-router-dom";
import { compact } from "@/lib/data";
import { formatCost, formatMs, llmWindows } from "@/lib/llm";
import { timeAgoReal } from "@/lib/time";
import { Link, useParams } from "@/components/app-link";
import type { AppOutlet } from "@/hooks/use-apps";
import { useLlmUsage, useScoreTrends } from "@/hooks/use-llm";

export function LlmReleases() {
  const params = useParams();
  const { app } = useOutletContext<AppOutlet>();
  const [window, setWindow] = useState<keyof typeof llmWindows>("7d");
  const [from, setFrom] = useState(() => new Date(Date.now() - llmWindows["7d"]).toISOString());
  const usage = useLlmUsage(app.id, { from }, "release");
  const scores = useScoreTrends(app.id, from, "release");

  return (
    <div className="min-w-0 space-y-4">
      <title>{`${app.name} · Releases — benemetrics`}</title>
      <select
        aria-label="Time window"
        className="rounded-md border bg-background px-2 py-1.5 text-sm"
        value={window}
        onChange={(event) => {
          const next = event.target.value as keyof typeof llmWindows;
          setWindow(next);
          setFrom(new Date(Date.now() - llmWindows[next]).toISOString());
        }}
      >
        {Object.keys(llmWindows).map((key) => (
          <option key={key} value={key}>
            Last {key}
          </option>
        ))}
      </select>
      {usage.error ? (
        <p role="alert" className="panel p-4 text-sm text-destructive">
          {usage.error}
        </p>
      ) : usage.loading || !usage.data ? (
        <p className="panel p-6 text-sm text-muted-foreground">Loading releases…</p>
      ) : usage.data.length === 0 ? (
        <p className="panel p-6 text-center font-mono text-sm text-muted-foreground">No model calls in this window.</p>
      ) : (
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="p-2">Release</th>
                <th className="p-2">Last call</th>
                <th className="p-2 text-right">Calls</th>
                <th className="p-2 text-right">Cost</th>
                <th className="p-2 text-right">Per call</th>
                <th className="p-2 text-right">Tokens</th>
                <th className="p-2 text-right">Errors</th>
                <th className="p-2 text-right">p95</th>
                <th className="p-2">Scores</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody>
              {usage.data.map((row) => (
                <tr key={row.key} className="border-t">
                  <td className="p-2 font-mono">{row.key || "—"}</td>
                  <td className="p-2 text-muted-foreground">{timeAgoReal(row.lastSeen)}</td>
                  <td className="p-2 text-right">{compact(row.calls)}</td>
                  <td className="p-2 text-right">{formatCost(row.costUsd)}</td>
                  <td className="p-2 text-right">
                    {formatCost(row.costUsd === null ? null : row.costUsd / row.calls)}
                  </td>
                  <td className="p-2 text-right">{compact(row.inputTokens + row.outputTokens)}</td>
                  <td className="p-2 text-right">{Math.round((row.errors / row.calls) * 100)}%</td>
                  <td className="p-2 text-right">{formatMs(row.p95)}</td>
                  <td className="p-2 font-mono text-xs text-muted-foreground">
                    {scores.data
                      ?.filter((score) => score.key === row.key)
                      .map((score) => (
                        <span key={score.name} className="mr-3">
                          {score.name} {score.mean === null ? "—" : score.mean.toFixed(2)} ({score.scores})
                        </span>
                      ))}
                  </td>
                  <td className="p-2 text-right">
                    {row.key && (
                      <Link
                        to="/projects/$projectId/apps/$appId"
                        params={params}
                        search={{ q: `release:"${row.key}"`, status: "all" }}
                        className="font-mono text-xs text-muted-foreground underline hover:text-foreground"
                      >
                        view issues
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {scores.error && (
        <p role="alert" className="text-sm text-destructive">
          {scores.error}
        </p>
      )}
    </div>
  );
}
