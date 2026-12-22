import { compact } from "@/lib/data";
import { formatCost, formatMs } from "@/lib/llm";
import { timeAgoReal } from "@/lib/time";
import { Pill } from "@/components/ui-kit";
import { ScorePills } from "@/components/llm-scores";
import { Link, useParams } from "@/components/app-link";
import type { LlmCall, LlmScore } from "@/hooks/use-llm";

export function CallRow({ call, scores = [] }: { call: LlmCall; scores?: LlmScore[] }) {
  const params = useParams();
  return (
    <Link
      to="/projects/$projectId/apps/$appId/traces/$traceId"
      params={{ ...params, traceId: call.traceId }}
      className="panel flex flex-wrap items-center gap-x-4 gap-y-1 p-3 text-sm hover:border-primary/40"
    >
      <Pill tone={call.status === "error" ? "destructive" : "muted"}>{call.kind}</Pill>
      <span className="min-w-0 break-all font-mono">{call.name}</span>
      <span className="text-muted-foreground">{call.model}</span>
      <ScorePills scores={scores} />
      <span className="ml-auto flex items-center gap-4 text-xs text-muted-foreground">
        <span>{compact(call.inputTokens + call.outputTokens)} tok</span>
        <span>{formatCost(call.costUsd)}</span>
        <span>{formatMs(call.latencyMs)}</span>
        <span>{timeAgoReal(call.startedAt)}</span>
      </span>
    </Link>
  );
}
