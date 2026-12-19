import { useCallback } from "react";
import { abortable, call, client, type Data } from "@/lib/client";
import { useResource } from "./use-resource";

export type BackendAlertRule = Data<ReturnType<typeof client.api.apps>["rules"]["get"]>[number];
export type BackendAlertTrigger = BackendAlertRule["trigger"];
export type BackendAlertOperator = NonNullable<BackendAlertRule["operator"]>;

const PAGE_SIZE = 50;

async function rulesPage(appId: string, cursor: string, signal?: AbortSignal) {
  const rules = await call(
    client.api.apps({ appId }).rules.get({
      query: { limit: String(PAGE_SIZE), ...(cursor && { cursor }) },
      ...abortable(signal),
    }),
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
      call(
        client.api.apps({ appId }).measurements.get({
          query: { q: prefix, limit: "50" },
          ...abortable(signal),
        }),
      ),
    [appId, prefix],
    { enabled },
  );
  return data ?? [];
}
