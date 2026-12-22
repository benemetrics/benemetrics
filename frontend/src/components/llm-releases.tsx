import { useState } from "react";
import { compact } from "@/lib/data";
import { formatCost, formatMs, llmWindows } from "@/lib/llm";
import { EventReleases } from "@/components/event-releases";
import { Stat } from "@/components/ui-kit";
import { useParams } from "@/components/app-link";
import { useLlmUsage, useScoreTrends } from "@/hooks/use-llm";

export function LlmReleases() {
  const { appId } = useParams();
  const [from] = useState(() => new Date(Date.now() - llmWindows["30d"]).toISOString());
  const usage = useLlmUsage(appId, { from }, "release");
  const scores = useScoreTrends(appId, from, "release");
  const cost = usage.data?.reduce((sum, row) => sum + (row.costUsd ?? 0), 0);

  return (
    <EventReleases
      stat={<Stat label="Cost" value={cost === undefined ? "—" : formatCost(cost)} hint="last 30 days, all releases" />}
      details={(version) => {
        const row = usage.data?.find((one) => one.key === version);
        if (!row) return null;
        return (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-6 gap-y-1 font-mono text-xs text-muted-foreground">
            <span>{compact(row.calls)} calls</span>
            <span>{formatCost(row.costUsd)}</span>
            <span>{formatCost(row.costUsd === null ? null : row.costUsd / row.calls)} per call</span>
            <span>{compact(row.inputTokens + row.outputTokens)} tokens</span>
            <span>{Math.round((row.errors / row.calls) * 100)}% errors</span>
            <span>p95 {formatMs(row.p95)}</span>
            {scores.data
              ?.filter((score) => score.key === version)
              .map((score) => (
                <span key={score.name}>
                  {score.name} {score.mean === null ? "—" : score.mean.toFixed(2)} ({score.scores})
                </span>
              ))}
          </div>
        );
      }}
    />
  );
}
