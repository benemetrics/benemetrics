import { fetchAllPages } from "@/lib/pagination";
import { useResource } from "./use-resource";

export interface ChannelRecord {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  secretsConfigured: string[];
  projectId: string | null;
  updatedAt: string;
}

export function useProjectChannels(projectId: string | undefined) {
  const resource = useResource<ChannelRecord[]>(
    (signal) =>
      fetchAllPages<ChannelRecord>(`/api/projects/${projectId}/channels`, signal, (c) => c.id),
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load channels." },
  );
  return {
    channels: resource.error ? [] : resource.data,
    error: resource.error,
    reload: resource.reload,
  };
}
