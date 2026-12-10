import type { MetricCard, MetricSummary } from "shared/metric-cards";
import { api } from "@/lib/api";
import { useResource } from "./use-resource";

export function useMetricCards(appId: string) {
  return useResource(
    (signal) => api.get<MetricCard[]>(`/api/apps/${appId}/metric-cards`, signal),
    [appId],
    { fallbackError: "Failed to load the metric cards." },
  );
}

// Every card's summaries over the last 24 hours, in one read. It refetches
// only when the cards' (metric, dimension) pairs change, not on a relabel.
export function useCardSummaries(appId: string, cards: MetricCard[] | null) {
  const pairs = JSON.stringify(
    (cards ?? []).map(({ metric, dimension }) => ({ metric, dimension })),
  );
  return useResource(
    async (signal) => {
      if (pairs === "[]") return [];
      const to = new Date();
      const params = new URLSearchParams({
        cards: pairs,
        from: new Date(to.getTime() - 24 * 60 * 60 * 1000).toISOString(),
        to: to.toISOString(),
      });
      const response = await api.get<{ data: MetricSummary[] }>(
        `/api/apps/${appId}/metrics/summary?${params.toString()}`,
        signal,
      );
      return response.data;
    },
    [appId, pairs],
    { fallbackError: "Failed to load the card values." },
  );
}
