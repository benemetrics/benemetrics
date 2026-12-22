import { Copy } from "lucide-react";
import { useOutletContext } from "react-router-dom";
import { copyToClipboard } from "@/lib/clipboard";
import { compact } from "@/lib/data";
import { callTree, formatCost, formatMs } from "@/lib/llm";
import { Btn, Pill, Stat } from "@/components/ui-kit";
import { Messages, ScorePills, Thumbs } from "@/components/llm-scores";
import { Link, useParams } from "@/components/app-link";
import { NotFoundPage } from "@/components/not-found";
import type { AppOutlet } from "@/hooks/use-apps";
import { useLlmScores, useLlmTrace, type LlmScore, type LlmTraceCall } from "@/hooks/use-llm";

function Step({
  appId,
  call,
  scores,
  depth,
  contentOff,
  canWrite,
}: {
  appId: string;
  call: LlmTraceCall;
  scores: LlmScore[] | null;
  depth: number;
  contentOff: boolean;
  canWrite: boolean;
}) {
  return (
    <div className="panel p-3 text-sm" style={{ marginLeft: depth * 20 }}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Pill tone={call.status === "error" ? "destructive" : "muted"}>{call.kind}</Pill>
        <span className="min-w-0 break-all font-mono">{call.name}</span>
        {call.model && <span className="text-muted-foreground">{call.model}</span>}
        <span className="ml-auto flex items-center gap-4 text-xs text-muted-foreground">
          {call.kind === "generation" && (
            <>
              <span>
                {compact(call.inputTokens)} in · {compact(call.outputTokens)} out
                {call.reasoningTokens > 0 && ` (${compact(call.reasoningTokens)} reasoning)`}
              </span>
              <span>{formatCost(call.costUsd)}</span>
            </>
          )}
          <span>{formatMs(call.latencyMs)}</span>
        </span>
      </div>
      {(call.errorType || call.finishReason || Object.keys(call.flags).length > 0 || (scores?.length ?? 0) > 0) && (
        <div className="mt-2 flex flex-wrap gap-2">
          <ScorePills scores={scores ?? []} />
          {call.errorType && <Pill tone="destructive">{call.errorType}</Pill>}
          {call.finishReason && (
            <Pill tone={call.finishReason === "length" ? "destructive" : "muted"}>{call.finishReason}</Pill>
          )}
          {Object.entries(call.flags).map(([flag, variant]) => (
            <Pill key={flag} tone="primary">
              {flag}={variant}
            </Pill>
          ))}
        </div>
      )}
      {call.input && <Messages label="Input" value={call.input} />}
      {call.output && <Messages label="Output" value={call.output} />}
      {contentOff && !call.input && !call.output && call.kind !== "agent" && (
        <p className="mt-2 text-xs text-muted-foreground">Content is not stored for this app.</p>
      )}
      {canWrite && call.kind === "generation" && scores && (
        <div className="mt-3 space-y-2 border-t pt-3">
          <h3 className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">Rate this call</h3>
          <Thumbs appId={appId} traceId={call.traceId} spanId={call.spanId} scores={scores} />
        </div>
      )}
    </div>
  );
}

export default function LlmTracePage() {
  const params = useParams();
  const { app, canWrite } = useOutletContext<AppOutlet>();
  const trace = useLlmTrace(app.id, params.traceId!);
  const scores = useLlmScores(app.id, [params.traceId!]);
  if (trace.notFound) return <NotFoundPage />;
  if (trace.error)
    return (
      <div role="alert" className="panel p-4 text-sm text-destructive">
        {trace.error}
      </div>
    );
  if (trace.loading || !trace.data)
    return <div className="panel p-6 text-sm text-muted-foreground">Loading trace…</div>;

  const generations = trace.data.filter((call) => call.kind === "generation");
  const priced = generations.filter((call) => call.costUsd !== null);
  const started = trace.data.map((call) => Date.parse(call.startedAt));
  const ended = trace.data.map((call, i) => started[i]! + call.latencyMs);
  const user = trace.data.find((call) => call.userId)?.userId;

  return (
    <div className="min-w-0 space-y-4">
      <title>{`${app.name} · Trace — benemetrics`}</title>
      <div className="flex items-center justify-between gap-3">
        <Link
          to="/projects/$projectId/apps/$appId/traces"
          params={params}
          className="font-mono text-xs text-muted-foreground hover:text-foreground"
        >
          ← Traces
        </Link>
        <Btn onClick={() => copyToClipboard(JSON.stringify(trace.data, null, 2), "Trace JSON")}>
          <Copy className="h-3.5 w-3.5" /> Copy as JSON
        </Btn>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Duration" value={formatMs(Math.max(...ended) - Math.min(...started))} />
        <Stat
          label="Tokens"
          value={compact(generations.reduce((sum, call) => sum + call.inputTokens + call.outputTokens, 0))}
          hint={`${generations.length} model call${generations.length === 1 ? "" : "s"}`}
        />
        <Stat
          label="Cost"
          value={priced.length ? formatCost(priced.reduce((sum, call) => sum + (call.costUsd ?? 0), 0)) : "—"}
          hint={priced.length < generations.length ? "some calls are unpriced" : undefined}
        />
        <Stat label="User" value={<span className="break-all font-mono text-base">{user ?? "—"}</span>} />
      </div>
      {trace.data.length === 200 && (
        <p className="text-xs text-muted-foreground">
          Showing the first 200 spans of this trace; the duration, tokens and cost cover only these.
        </p>
      )}
      <div className="space-y-2">
        {callTree(trace.data).map(({ row, depth }) => (
          <Step
            key={`${row.spanId}-${row.startedAt}`}
            appId={app.id}
            canWrite={canWrite}
            call={row}
            scores={scores.data?.filter((score) => score.spanId === row.spanId) ?? null}
            depth={depth}
            contentOff={app.aiConfig?.contentMode !== "full" && app.aiConfig?.contentMode !== "redacted"}
          />
        ))}
      </div>
    </div>
  );
}
