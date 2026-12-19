import { abortable, call, client } from "@/lib/client";
import { useResource } from "./use-resource";

export function useAlertConnectionOptions() {
  return useResource(
    (signal) => call(client.api["alert-connections"].get({ query: { limit: "200" }, ...abortable(signal) })),
    [],
    { fallbackError: "Failed to load alert connections." },
  );
}

export function useAlertConnections() {
  return useResource(
    (signal) => call(client.api.settings["alert-connections"].get({ query: { limit: "200" }, ...abortable(signal) })),
    [],
    { fallbackError: "Failed to load alert connections." },
  );
}
