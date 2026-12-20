import { abortable, call, client } from "@/lib/client";
import { useResource } from "./use-resource";

export function useConnection() {
  const resource = useResource(
    (signal) => call(client.api.settings.connections.get(abortable(signal))),
    [],
  );
  return {
    connection: resource.data?.[0] ?? null,
    loading: resource.loading && resource.data === null,
    error: resource.error,
    reload: resource.reload,
  };
}
