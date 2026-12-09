import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { ProjectRecord } from "@/hooks/use-projects";
import { useResource } from "@/hooks/use-resource";
import type { FeatureFlagStatus, FlagResults } from "shared/feature-flags";

// The flags page header: the project, its flag counts per status and a key
// for the live stream. Flags and segments load page by page on their own.
export function useProjectFlags(projectId: string | undefined) {
  return useResource(
    async (signal) => {
      const [project, counts, apps] = await Promise.all([
        api.get<ProjectRecord>(`/api/projects/${projectId}`, signal),
        api.get<Array<{ status: FeatureFlagStatus; count: number }>>(
          `/api/projects/${projectId}/feature-flags/counts`,
          signal,
        ),
        // Any app in the project can authorize the project's flag SSE
        // stream; the public key is the DSN key, not a secret.
        api.get<Array<{ publicKey: string }>>(`/api/projects/${projectId}/apps?limit=1`, signal),
      ]);
      return { project, counts, livePublicKey: apps[0]?.publicKey ?? null };
    },
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load feature flags." },
  );
}

// One flag's results; refetched when the flag changes. A failed load (for
// example ClickHouse down) shows the flag without stats.
export function useFlagResults(projectId: string, flagId: string, updatedAt: string) {
  const { data } = useResource(
    (signal) =>
      api.get<FlagResults>(`/api/projects/${projectId}/feature-flags/${flagId}/results`, signal),
    [projectId, flagId, updatedAt],
  );
  return data ?? undefined;
}

export function useFlagLiveUpdates(publicKey: string | null, onRefetch: () => void): boolean {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!publicKey || typeof EventSource === "undefined") {
      setConnected(false);
      return;
    }
    const source = new EventSource(`/ofrep/v1/events?sentry_key=${encodeURIComponent(publicKey)}`);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onRefetch();
      }, 300);
    };
    const onMessage = (event: MessageEvent<string>) => {
      try {
        const data = JSON.parse(event.data) as { type?: unknown };
        if (data.type === "refetchEvaluation") schedule();
      } catch {}
    };
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = onMessage;
    return () => {
      if (timer) clearTimeout(timer);
      source.close();
    };
  }, [publicKey, onRefetch]);
  return connected;
}
