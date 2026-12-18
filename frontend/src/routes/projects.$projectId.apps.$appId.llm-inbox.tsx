import { useState } from "react";
import { useOutletContext } from "react-router-dom";
import { compact } from "@/lib/data";
import { formatCost, formatMs } from "@/lib/llm";
import { timeAgoReal } from "@/lib/time";
import { Btn, Pill } from "@/components/ui-kit";
import { ScorePills } from "@/components/llm-scores";
import { Link, useParams } from "@/components/app-link";
import type { AppOutlet } from "@/hooks/use-apps";
import { useLlmInbox } from "@/hooks/use-llm";

const windows = { "24h": 86_400_000, "7d": 604_800_000, "30d": 2_592_000_000 } as const;

const reasons = {
  error: "failed",
  low_score: "low score",
  cost: "high cost",
} as const;

export default function LlmInboxPage() {
  const params = useParams();
  const { app } = useOutletContext<AppOutlet>();
  const [window, setWindow] = useState<keyof typeof windows>("7d");
  const [from, setFrom] = useState(() => new Date(Date.now() - windows["7d"]).toISOString());
  const [lowScore, setLowScore] = useState(0);
  const inbox = useLlmInbox(app.id, from, lowScore);

  return (
    <div className="min-w-0 space-y-4">
      <title>{`${app.name} · LLM inbox — benemetrics`}</title>
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Time window"
          className="rounded-md border bg-background px-2 py-1.5 text-sm"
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
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Low score at or below
          <input
            type="number"
            step="any"
            aria-label="Low score"
            className="w-20 rounded-md border bg-background px-2 py-1.5 text-sm text-foreground"
            value={lowScore}
            onChange={(event) => setLowScore(Number(event.target.value))}
          />
        </label>
        <p className="text-sm text-muted-foreground">
          Calls that failed, have a low score, or cost more than 3× the window's average.
        </p>
      </div>
      {inbox.error ? (
        <p role="alert" className="panel p-4 text-sm text-destructive">
          {inbox.error}
        </p>
      ) : inbox.loading || !inbox.data ? (
        <p className="panel p-6 text-sm text-muted-foreground">Loading inbox…</p>
      ) : inbox.data.length === 0 ? (
        <p className="panel p-6 text-center font-mono text-sm text-muted-foreground">Nothing needs a look.</p>
      ) : (
        <div className="space-y-2">
          {inbox.data.map((call) => (
            <Link
              key={`${call.traceId}-${call.spanId}`}
              to="/projects/$projectId/apps/$appId/llm/$traceId"
              params={{ ...params, traceId: call.traceId }}
              className="panel flex flex-wrap items-center gap-x-4 gap-y-1 p-3 text-sm hover:border-primary/40"
            >
              {call.reasons.map((reason) => (
                <Pill key={reason} tone="destructive">
                  {reasons[reason]}
                </Pill>
              ))}
              <span className="min-w-0 break-all font-mono">{call.name}</span>
              <span className="text-muted-foreground">{call.model}</span>
              {call.errorType && <span className="text-xs text-destructive">{call.errorType}</span>}
              <ScorePills scores={call.scores} />
              <span className="ml-auto flex items-center gap-4 text-xs text-muted-foreground">
                <span>{compact(call.inputTokens + call.outputTokens)} tok</span>
                <span>{formatCost(call.costUsd)}</span>
                <span>{formatMs(call.latencyMs)}</span>
                <span>{timeAgoReal(call.startedAt)}</span>
              </span>
            </Link>
          ))}
          {inbox.moreError && (
            <p role="alert" className="text-sm text-destructive">
              {inbox.moreError}
            </p>
          )}
          {inbox.hasMore && (
            <Btn onClick={inbox.loadMore} disabled={inbox.loadingMore}>
              {inbox.loadingMore ? "Loading…" : "Load more"}
            </Btn>
          )}
        </div>
      )}
    </div>
  );
}
