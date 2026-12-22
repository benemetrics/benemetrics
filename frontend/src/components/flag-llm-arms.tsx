import { useState } from "react";
import { EditStep } from "@/components/create-forms";
import { useProjectAiApps } from "@/hooks/use-projects";
import { useLlmArmScores, useLlmArms } from "@/hooks/use-llm";
import { compact } from "@/lib/data";
import { compareArms, formatCost, formatMs } from "@/lib/llm";

const windows = { "24h": 86_400_000, "7d": 604_800_000, "30d": 2_592_000_000 } as const;

const change = (value: number | null | undefined) =>
  value === null || value === undefined ? "" : `${value > 0 ? "+" : ""}${Math.round(value * 100)}%`;

export function FlagLlmArms({
  projectId,
  flagKey,
  baseline,
}: {
  projectId: string;
  flagKey: string;
  baseline: string;
}) {
  const aiApps = useProjectAiApps(projectId).data ?? [];
  const [picked, setPicked] = useState<string>();
  const [range, setRange] = useState<keyof typeof windows>("7d");
  const [from, setFrom] = useState(() => new Date(Date.now() - windows["7d"]).toISOString());
  const app = aiApps.find((candidate) => candidate.id === picked) ?? aiApps[0];
  const arms = useLlmArms(app?.id, flagKey, from);
  const armScores = useLlmArmScores(app?.id, flagKey, from);
  if (!app) return null;

  const rows = arms.data
    ? compareArms(
        arms.data.map((arm) => ({
          ...arm,
          scores: (armScores.data ?? [])
            .filter((score) => score.key === arm.arm)
            .map(({ name, mean, numeric }) => ({ name, mean, count: numeric })),
        })),
        baseline,
      )
    : [];
  const scoreNames = [...new Set(rows.flatMap((row) => Object.keys(row.scores)))].sort();
  const select = "rounded-md border bg-background px-2 py-1 text-xs";

  return (
    <EditStep
      n={4}
      title="LLM"
      hint="What each arm cost, how fast it was and how it scored. Not tested for significance."
      action={
        <div className="flex items-center gap-2">
          {aiApps.length > 1 && (
            <select
              aria-label="AI app"
              className={select}
              value={app.id}
              onChange={(event) => setPicked(event.target.value)}
            >
              {aiApps.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="LLM window"
            className={select}
            value={range}
            onChange={(event) => {
              const next = event.target.value as keyof typeof windows;
              setRange(next);
              setFrom(new Date(Date.now() - windows[next]).toISOString());
            }}
          >
            {Object.keys(windows).map((key) => (
              <option key={key} value={key}>
                Last {key}
              </option>
            ))}
          </select>
        </div>
      }
    >
      {arms.error ? (
        <p role="alert" className="text-xs text-destructive">
          {arms.error}
        </p>
      ) : arms.loading || !arms.data ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No model calls carry this flag in the window. The exporter must send the flag as a{" "}
          <code>feature_flag.evaluation</code> span event.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-xs">
            <thead className="text-left font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="p-2">Arm</th>
                <th className="p-2 text-right">Calls</th>
                <th className="p-2 text-right">Traces</th>
                <th className="p-2 text-right">Error rate</th>
                <th className="p-2 text-right">Cost / trace</th>
                <th className="p-2 text-right">Tokens / trace</th>
                <th className="p-2 text-right">p95</th>
                {scoreNames.map((name) => (
                  <th key={name} className="p-2 text-right">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.arm} className="border-t">
                  <td className="p-2 font-mono">
                    {row.arm}
                    {row.arm === baseline && <span className="ml-1 text-muted-foreground">(baseline)</span>}
                  </td>
                  <td className="p-2 text-right">{compact(row.calls)}</td>
                  <td className="p-2 text-right">{compact(row.traces)}</td>
                  <td className="p-2 text-right">
                    {(row.errorRate * 100).toFixed(1)}%{" "}
                    <span className="text-muted-foreground">{change(row.delta?.errorRate)}</span>
                  </td>
                  <td className="p-2 text-right">
                    {formatCost(row.costPerTrace)}{" "}
                    <span className="text-muted-foreground">{change(row.delta?.costPerTrace)}</span>
                  </td>
                  <td className="p-2 text-right">{compact(Math.round(row.tokensPerTrace))}</td>
                  <td className="p-2 text-right">
                    {formatMs(row.p95)} <span className="text-muted-foreground">{change(row.delta?.p95)}</span>
                  </td>
                  {scoreNames.map((name) => {
                    const score = row.scores[name];
                    return (
                      <td key={name} className="p-2 text-right">
                        {score?.mean == null ? "—" : score.mean.toFixed(2)}{" "}
                        <span className="text-muted-foreground">{score ? `n=${score.count}` : ""}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </EditStep>
  );
}
