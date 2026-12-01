import { fetchAllPages } from "@/lib/pagination";
import type { AlertMetric } from "@/lib/data";
import { useResource } from "./use-resource";

export type BackendAlertOperator = "gt" | "lt";
export type BackendAlertTrigger = "threshold" | "new_issue" | "regression";

export interface BackendAlertRule {
  id: string;
  name: string;
  trigger: BackendAlertTrigger;
  metric: AlertMetric | null;
  operator: BackendAlertOperator | null;
  threshold: number | null;
  windowSeconds: number | null;
  measurement: string | null;
  percentile: number | null;
  appId: string;
  channelIds: string[];
  isEnabled: boolean;
  lastTriggeredAt: string | null;
  updatedAt: string;
}

export function useAlertRules(appId: string) {
  const { data, error, loading, reload } = useResource(
    (signal) =>
      fetchAllPages<BackendAlertRule>(`/api/apps/${appId}/rules`, signal, (rule) => rule.id, 100),
    [appId],
    { fallbackError: "Failed to load alert rules." },
  );
  return { rules: data, error, loading, reload };
}

export function useMeasurements(appId: string) {
  // A failed load leaves the known names and free text: the picker stays usable.
  const { data } = useResource(
    (signal) =>
      fetchAllPages<string>(
        `/api/apps/${appId}/measurements`,
        signal,
        (measurement) => measurement,
        100,
      ),
    [appId],
  );
  return data ?? [];
}
