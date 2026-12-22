import { useMemo } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";
import { llmWindows } from "@/lib/llm";
import { Btn, Pill } from "@/components/ui-kit";
import { CallRow } from "@/components/llm-call-row";
import type { AppOutlet } from "@/hooks/use-apps";
import { useLlmCalls, useLlmScores, type LlmFilters } from "@/hooks/use-llm";

const dimensions = ["model", "userId", "feature", "source", "release", "environment", "status", "reviewed"] as const;

const select = "rounded-md border bg-background px-2 py-1.5 text-sm";

export function LlmCalls() {
  const { app } = useOutletContext<AppOutlet>();
  const [search, setSearch] = useSearchParams();
  const requested = search.get("window") ?? "";
  const window = requested in llmWindows ? (requested as keyof typeof llmWindows) : "24h";
  const from = useMemo(() => new Date(Date.now() - llmWindows[window]).toISOString(), [window]);
  const filters: LlmFilters = {
    from,
    ...Object.fromEntries(dimensions.flatMap((key) => (search.get(key) ? [[key, search.get(key)!]] : []))),
  };
  const calls = useLlmCalls(app.id, filters);
  const scores = useLlmScores(app.id, calls.data?.map((call) => call.traceId) ?? []);
  const set = (key: string, value: string | null) =>
    setSearch((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });

  return (
    <section className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Call time window"
          className={select}
          value={window}
          onChange={(event) => set("window", event.target.value)}
        >
          {Object.keys(llmWindows).map((key) => (
            <option key={key} value={key}>
              Last {key}
            </option>
          ))}
        </select>
        <select
          aria-label="Call status"
          className={select}
          value={search.get("status") ?? ""}
          onChange={(event) => set("status", event.target.value)}
        >
          <option value="">Any status</option>
          <option value="ok">ok</option>
          <option value="error">error</option>
        </select>
        <select
          aria-label="Call review"
          className={select}
          value={search.get("reviewed") ?? ""}
          onChange={(event) => set("reviewed", event.target.value)}
        >
          <option value="">Any review</option>
          <option value="false">Not reviewed</option>
          <option value="true">Reviewed</option>
        </select>
        {dimensions
          .filter((key) => key !== "status" && key !== "reviewed" && search.get(key))
          .map((key) => (
            <button key={key} type="button" onClick={() => set(key, null)}>
              <Pill tone="primary">
                {key}: {search.get(key)} ✕
              </Pill>
            </button>
          ))}
      </div>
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
            <CallRow
              key={`${call.traceId}-${call.spanId}`}
              call={call}
              scores={scores.data?.filter((score) => score.traceId === call.traceId && score.spanId === call.spanId)}
            />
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
  );
}
