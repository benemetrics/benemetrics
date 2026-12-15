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

export function useCardStats(
  appId: string,
  card: Pick<MetricCard, "metric" | "dimension">,
  tick: number,
) {
  return useResource(
    async (signal) => {
      const to = new Date();
      const response = await call(
        client.api.apps({ appId }).metrics.stats.get({
          query: {
            metric: card.metric,
            ...(card.dimension !== null && { dimension: card.dimension }),
            from: new Date(to.getTime() - 24 * 60 * 60 * 1000).toISOString(),
            to: to.toISOString(),
          },
          ...abortable(signal),
        }),
      );
      return response.data;
    },
    [appId, card.metric, card.dimension, tick],
    { fallbackError: "Failed to load the card value." },
  );
}
