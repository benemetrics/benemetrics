import { useOutletContext } from "react-router-dom";
import { compact } from "@/lib/data";
import { callTree, formatCost, formatMs } from "@/lib/llm";
import { Pill, Stat } from "@/components/ui-kit";
import { Link, useParams } from "@/components/app-link";
import { NotFoundPage } from "@/components/not-found";
import type { AppOutlet } from "@/hooks/use-apps";
import { useLlmTrace, type LlmTraceCall } from "@/hooks/use-llm";

function Content({ label, value }: { label: string; value: string }) {
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-xs text-muted-foreground">{label}</summary>
      <pre className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-code p-2 font-mono text-xs">
        {value}
      </pre>
    </details>
  );
}

function Step({ call, depth, contentOff }: { call: LlmTraceCall; depth: number; contentOff: boolean }) {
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
              </span>
              <span>{formatCost(call.costUsd)}</span>
            </>
          )}
          <span>{formatMs(call.latencyMs)}</span>
        </span>
      </div>
      {(call.errorType || Object.keys(call.flags).length > 0) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {call.errorType && <Pill tone="destructive">{call.errorType}</Pill>}
          {Object.entries(call.flags).map(([flag, variant]) => (
            <Pill key={flag} tone="primary">
              {flag}={variant}
            </Pill>
          ))}
        </div>
      )}
      {call.input && <Content label="Input" value={call.input} />}
      {call.output && <Content label="Output" value={call.output} />}
      {contentOff && !call.input && !call.output && call.kind !== "agent" && (
        <p className="mt-2 text-xs text-muted-foreground">Content is not stored for this app.</p>
      )}
    </div>
  );
}

export default function LlmTracePage() {
  const params = useParams();
  const { app } = useOutletContext<AppOutlet>();
  const trace = useLlmTrace(app.id, params.traceId!);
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
      <Link
        to="/projects/$projectId/apps/$appId/llm"
        params={params}
        className="font-mono text-xs text-muted-foreground hover:text-foreground"
      >
        ← LLM
      </Link>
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
      <div className="space-y-2">
        {callTree(trace.data).map(({ row, depth }) => (
          <Step
            key={row.spanId}
            call={row}
            depth={depth}
            contentOff={app.aiConfig?.contentMode !== "full" && app.aiConfig?.contentMode !== "redacted"}
          />
        ))}
      </div>
    </div>
  );
}
