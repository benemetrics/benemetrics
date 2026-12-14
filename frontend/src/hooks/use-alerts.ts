import { useCallback } from "react";
import { api } from "@/lib/api";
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
  /** Its target channels, named; none targets every project channel. */
  channels: { id: string; name: string }[];
  isEnabled: boolean;
  lastTriggeredAt: string | null;
  updatedAt: string;
}

const PAGE_SIZE = 50;

async function rulesPage(appId: string, cursor: string, signal?: AbortSignal) {
  const rules = await api.get<BackendAlertRule[]>(
    `/api/apps/${appId}/rules?limit=${PAGE_SIZE}${cursor && `&cursor=${cursor}`}`,
    signal,
  );
  return { rules, more: rules.length === PAGE_SIZE };
}

/** An app's alert rules, newest first, one page at a time. */
export function useAlertRules(appId: string) {
  const resource = useResource((signal) => rulesPage(appId, "", signal), [appId], {
    fallbackError: "Failed to load alert rules.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.rules.at(-1)?.id;
    if (!cursor) return;
    const next = await rulesPage(appId, cursor);
    // Appended only to the page it continues.
    mutate((current) =>
      current.rules.at(-1)?.id === cursor
        ? { rules: [...current.rules, ...next.rules], more: next.more }
        : current,
    );
  }, [data, mutate, appId]);
  return { ...resource, loadMore };
}

/**
 * The app's measurement names starting with `prefix`, the first 50, as
 * suggestions while the editor is open (`enabled`). A failed load leaves the
 * known names and free text: the picker stays usable.
 */
export function useMeasurements(appId: string, prefix: string, enabled: boolean) {
  const { data } = useResource(
    (signal) =>
      api.get<string[]>(
        `/api/apps/${appId}/measurements?${new URLSearchParams({ q: prefix, limit: "50" })}`,
        signal,
      ),
    [appId, prefix],
    { enabled },
  );
  return data ?? [];
}
