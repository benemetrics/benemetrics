import type { MetricCard } from "shared/metric-cards";
import { abortable, call, client } from "@/lib/client";
import { useResource } from "./use-resource";

export function useMetricCards(appId: string) {
  return useResource(
    (signal) => call(client.api.apps({ appId })["metric-cards"].get(abortable(signal))),
    [appId],
    { fallbackError: "Failed to load the metric cards." },
  );
}

export function useCardSummaries(appId: string, cards: MetricCard[] | null, tick: number) {
  const list = (cards ?? []).map(({ metric, dimension }) => ({ metric, dimension }));
  return useResource(
    async (signal) => {
      if (list.length === 0) return [];
      const to = new Date();
      const response = await call(
        client.api.apps({ appId }).metrics.summary.get({
          query: {
            cards: list,
            from: new Date(to.getTime() - 24 * 60 * 60 * 1000).toISOString(),
            to: to.toISOString(),
          },
          ...abortable(signal),
        }),
      );
      return response.data;
    },
    [appId, JSON.stringify(list), tick],
    { fallbackError: "Failed to load the card values." },
  );
}
