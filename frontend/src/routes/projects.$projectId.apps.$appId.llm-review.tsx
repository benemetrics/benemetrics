import { useState } from "react";
import { useOutletContext } from "react-router-dom";
import { compact } from "@/lib/data";
import { formatCost, formatMs } from "@/lib/llm";
import { Btn, Pill } from "@/components/ui-kit";
import { Messages, Thumbs } from "@/components/llm-scores";
import type { AppOutlet } from "@/hooks/use-apps";
import { useLlmCalls, useLlmTrace } from "@/hooks/use-llm";

export default function LlmReviewPage() {
  const { app, canWrite } = useOutletContext<AppOutlet>();
  const [done, setDone] = useState<string[]>([]);
  const [from] = useState(() => new Date(Date.now() - 2_592_000_000).toISOString());
  const queue = useLlmCalls(app.id, { from, kind: "generation", reviewed: "false" });
  const current = queue.data?.find((call) => !done.includes(call.spanId));
  const trace = useLlmTrace(app.id, current?.traceId ?? "", current !== undefined);
  const detail = trace.data?.find((call) => call.spanId === current?.spanId);

  if (!canWrite)
    return <p className="panel p-6 text-sm text-muted-foreground">Reviewing needs write access to this app.</p>;
  if (app.aiConfig?.contentMode === undefined || app.aiConfig.contentMode === "off")
    return (
      <p className="panel p-6 text-sm text-muted-foreground">
        Reviewing needs stored prompts. Turn on redacted or full content in LLM setup.
      </p>
    );
  if (queue.error)
    return (
      <p role="alert" className="panel p-4 text-sm text-destructive">
        {queue.error}
      </p>
    );
  if (queue.loading || !queue.data) return <p className="panel p-6 text-sm text-muted-foreground">Loading queue…</p>;
  if (!current)
    return queue.hasMore ? (
      <Btn onClick={queue.loadMore} disabled={queue.loadingMore}>
        {queue.loadingMore ? "Loading…" : "Load more"}
      </Btn>
    ) : (
      <p className="panel p-6 text-center font-mono text-sm text-muted-foreground">
        Every call from the last 30 days has a review.
      </p>
    );

  return (
    <div className="min-w-0 space-y-4">
      <title>{`${app.name} · LLM review — benemetrics`}</title>
      <div className="panel space-y-3 p-4 text-sm">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Pill>{current.model}</Pill>
          <span className="break-all font-mono">{current.name}</span>
          <span className="ml-auto flex items-center gap-4 text-xs text-muted-foreground">
            <span>{compact(current.inputTokens + current.outputTokens)} tok</span>
            <span>{formatCost(current.costUsd)}</span>
            <span>{formatMs(current.latencyMs)}</span>
          </span>
        </div>
        {trace.error ? (
          <p role="alert" className="text-destructive">
            {trace.error}
          </p>
        ) : !detail ? (
          <p className="text-muted-foreground">Loading conversation…</p>
        ) : (
          <>
            {detail.input && <Messages label="Input" value={detail.input} />}
            {detail.output && <Messages label="Output" value={detail.output} />}
          </>
        )}
        <Thumbs
          appId={app.id}
          traceId={current.traceId}
          spanId={current.spanId}
          onScored={() => setDone((spans) => [...spans, current.spanId])}
        />
        <Btn onClick={() => setDone((spans) => [...spans, current.spanId])}>Skip</Btn>
      </div>
    </div>
  );
}
