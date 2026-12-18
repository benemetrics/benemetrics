import { useState } from "react";
import { abortable, call, client, type Data } from "@/lib/client";
import { useResource } from "./use-resource";

export interface LlmFilters {
  from: string;
  to?: string;
  kind?: string;
  model?: string;
  status?: string;
  userId?: string;
  feature?: string;
  release?: string;
  environment?: string;
}

export type LlmGroup = "none" | "model" | "user" | "feature" | "release" | "environment";

type Calls = ReturnType<typeof client.api.apps>["llm"]["calls"]["get"];
export type LlmCall = Data<Calls>["data"][number];
export type LlmUsage = Data<ReturnType<typeof client.api.apps>["llm"]["usage"]["get"]>["data"][number];
export type LlmTraceCall = Data<
  ReturnType<ReturnType<typeof client.api.apps>["llm"]["traces"]>["get"]
>["data"][number];

const queryOf = (filters: LlmFilters) =>
  Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined)) as LlmFilters;

export function useLlmUsage(appId: string, filters: LlmFilters, groupBy: LlmGroup) {
  return useResource(
    async (signal) =>
      (
        await call(
          client.api.apps({ appId }).llm.usage.get({ query: { ...queryOf(filters), groupBy }, ...abortable(signal) }),
        )
      ).data,
    [appId, JSON.stringify(filters), groupBy],
    { fallbackError: "Failed to load LLM usage." },
  );
}

export function useLlmCalls(appId: string, filters: LlmFilters) {
  const key = JSON.stringify([appId, filters]);
  const [more, setMore] = useState<{ key: string; rows: LlmCall[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const first = useResource(
    async (signal) => {
      setMore(null);
      return call(client.api.apps({ appId }).llm.calls.get({ query: queryOf(filters), ...abortable(signal) }));
    },
    [key],
    { fallbackError: "Failed to load LLM calls." },
  );
  const extra = more?.key === key ? more : null;
  const next = extra ? extra.next : (first.data?.nextCursor ?? null);
  const loadMore = async () => {
    if (!next) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await call(
        client.api.apps({ appId }).llm.calls.get({ query: { ...queryOf(filters), cursor: next } }),
      );
      setMore({ key, rows: [...(extra?.rows ?? []), ...page.data], next: page.nextCursor });
    } catch (cause) {
      setMoreError(cause instanceof Error ? cause.message : "Failed to load more calls.");
    } finally {
      setLoadingMore(false);
    }
  };
  return {
    ...first,
    data: first.data ? [...first.data.data, ...(extra?.rows ?? [])] : null,
    hasMore: next !== null,
    loadMore,
    loadingMore,
    moreError,
  };
}

export function useLlmTrace(appId: string, traceId: string) {
  return useResource(
    async (signal) => (await call(client.api.apps({ appId }).llm.traces({ traceId }).get(abortable(signal)))).data,
    [appId, traceId],
    { fallbackError: "Failed to load the trace." },
  );
}
