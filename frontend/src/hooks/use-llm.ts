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
  sort?: "cost";
  limit?: number;
}

export type LlmGroup = "none" | "model" | "user" | "feature" | "source" | "release" | "environment" | "hour" | "day";

type Calls = ReturnType<typeof client.api.apps>["llm"]["calls"]["get"];
export type LlmCall = Data<Calls>["data"][number];
export type LlmScore = Data<ReturnType<typeof client.api.apps>["llm"]["scores"]["get"]>["data"][number];
export type ScoreGroup = "none" | "model" | "feature" | "release" | "day";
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

export function useScoreTrends(appId: string, from: string, groupBy: ScoreGroup) {
  return useResource(
    async (signal) =>
      (await call(client.api.apps({ appId }).llm.scores.usage.get({ query: { from, groupBy }, ...abortable(signal) })))
        .data,
    [appId, from, groupBy],
    { fallbackError: "Failed to load score trends." },
  );
}

export function useLlmScores(appId: string, traceIds: string[]) {
  const ids = [...new Set(traceIds)];
  return useResource(
    async (signal) => {
      const rows: LlmScore[] = [];
      for (let from = 0; from < ids.length; from += 100) {
        let cursor: string | undefined;
        do {
          const page = await call(
            client.api.apps({ appId }).llm.scores.get({
              query: { traceIds: ids.slice(from, from + 100), ...(cursor && { cursor }) },
              ...abortable(signal),
            }),
          );
          rows.push(...page.data);
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
      }
      return rows;
    },
    [appId, ids.join(",")],
    { fallbackError: "Failed to load the scores.", enabled: ids.length > 0 },
  );
}

export function useLlmTrace(appId: string, traceId: string) {
  return useResource(
    async (signal) => (await call(client.api.apps({ appId }).llm.traces({ traceId }).get(abortable(signal)))).data,
    [appId, traceId],
    { fallbackError: "Failed to load the trace." },
  );
}

export function useLlmArmScores(appId: string | undefined, flagKey: string, from: string) {
  return useResource(
    async (signal) =>
      (
        await call(
          client.api
            .apps({ appId: appId! })
            .llm.scores.usage.get({ query: { from, groupBy: "arm", flag: flagKey }, ...abortable(signal) }),
        )
      ).data,
    [appId, flagKey, from],
    { fallbackError: "Failed to load the LLM scores.", enabled: appId !== undefined },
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
