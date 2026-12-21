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
  source?: string;
  release?: string;
  environment?: string;
  score?: string;
  maxScore?: number;
  reviewed?: "true" | "false";
}

export type LlmGroup = "none" | "model" | "user" | "feature" | "source" | "release" | "environment" | "hour" | "day";

type Calls = ReturnType<typeof client.api.apps>["llm"]["calls"]["get"];
export type LlmCall = Data<Calls>["data"][number];
export type LlmUsage = Data<ReturnType<typeof client.api.apps>["llm"]["usage"]["get"]>["data"][number];
export type LlmInboxCall = Data<ReturnType<typeof client.api.apps>["llm"]["inbox"]["get"]>["data"][number];
export type LlmScore = LlmCall["scores"][number];
export type ScoreGroup = "none" | "model" | "feature" | "release" | "day";
export type ScoreTrend = Data<
  ReturnType<typeof client.api.apps>["llm"]["scores"]["usage"]["get"]
>["data"][number];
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

function useCallPages<T>(
  key: string,
  fetchPage: (cursor?: string, signal?: AbortSignal) => Promise<{ data: T[]; nextCursor: string | null }>,
  fallbackError: string,
) {
  const [more, setMore] = useState<{ key: string; rows: T[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const first = useResource(
    async (signal) => {
      setMore(null);
      return fetchPage(undefined, signal);
    },
    [key],
    { fallbackError },
  );
  const extra = more?.key === key ? more : null;
  const next = extra ? extra.next : (first.data?.nextCursor ?? null);
  const loadMore = async () => {
    if (!next) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await fetchPage(next);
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

export function useLlmCalls(appId: string, filters: LlmFilters) {
  return useCallPages<LlmCall>(
    JSON.stringify([appId, filters]),
    (cursor, signal) =>
      call(
        client.api
          .apps({ appId })
          .llm.calls.get({ query: { ...queryOf(filters), ...(cursor && { cursor }) }, ...abortable(signal) }),
      ),
    "Failed to load LLM calls.",
  );
}

export function useLlmInbox(appId: string, from: string, lowScore: number) {
  return useCallPages<LlmInboxCall>(
    JSON.stringify([appId, from, lowScore]),
    (cursor, signal) =>
      call(
        client.api.apps({ appId }).llm.inbox.get({ query: { from, lowScore, ...(cursor && { cursor }) }, ...abortable(signal) }),
      ),
    "Failed to load the inbox.",
  );
}

export function useScoreTrends(appId: string, from: string, groupBy: ScoreGroup) {
  return useResource(
    async (signal) =>
      (await call(client.api.apps({ appId }).llm.scores.usage.get({ query: { from, groupBy }, ...abortable(signal) })))
        .data,
    [appId, from, groupBy],
    { fallbackError: "Failed to load score trends." },
  );
}

export function useLlmTrace(appId: string, traceId: string, enabled = true) {
  return useResource(
    async (signal) => (await call(client.api.apps({ appId }).llm.traces({ traceId }).get(abortable(signal)))).data,
    [appId, traceId],
    { fallbackError: "Failed to load the trace.", enabled },
  );
}

export function useLlmArms(appId: string | undefined, flagKey: string, from: string) {
  return useResource(
    async (signal) =>
      (
        await call(
          client.api.apps({ appId: appId! }).llm.flags({ flagKey }).arms.get({ query: { from }, ...abortable(signal) }),
        )
      ).data,
    [appId, flagKey, from],
    { fallbackError: "Failed to load the LLM results.", enabled: appId !== undefined },
  );
}
