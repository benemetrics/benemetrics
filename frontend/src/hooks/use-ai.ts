import { useEffect } from "react";
import { abortable, call, client } from "@/lib/client";
import { useResource } from "./use-resource";

export function useAiModel() {
  return useResource((signal) => call(client.api.ai.get(abortable(signal))), []);
}

export function useAiTracking() {
  return useResource((signal) => call(client.api.settings.ai.tracking.get(abortable(signal))), []);
}

export function useSuggestion(appId: string, issueId: string) {
  const suggestion = useResource(
    (signal) => call(client.api.apps({ appId }).issues({ id: issueId }).suggestion.get(abortable(signal))),
    [appId, issueId],
  );
  const {
    data, error, loading, notFound,
    reload,
  } = suggestion;
  useEffect(() => {
    if (loading || error || notFound || data?.text !== null || data.failed) return;
    const timer = setTimeout(reload, 2000);
    return () => clearTimeout(timer);
  }, [data, error, loading, notFound, reload]);
  return suggestion;
}
