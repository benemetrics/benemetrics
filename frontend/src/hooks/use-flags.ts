import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { ProjectRecord } from "@/hooks/use-projects";
import { useResource } from "@/hooks/use-resource";
import { fetchAllPages } from "@/lib/pagination";
import type { BackendFlag, BackendSegment } from "@/lib/flag-view";
import type { FlagResults } from "shared/feature-flags";

export function useProjectFlags(projectId: string | undefined) {
  return useResource(
    async (signal) => {
      const [project, flags, segments, apps, results] = await Promise.all([
        api.get<ProjectRecord>(`/api/projects/${projectId}`, signal),
        fetchAllPages<BackendFlag>(
          `/api/feature-flags?projectId=${projectId}`,
          signal,
          (flag) => flag.id,
        ),
        fetchAllPages<BackendSegment>(
          `/api/feature-flags/segments?projectId=${projectId}`,
          signal,
          (segment) => segment.id,
        ),
        // Any app in the project can authorize the project's flag SSE
        // stream; the public key is the DSN key, not a secret.
        api.get<Array<{ publicKey: string }>>(`/api/projects/${projectId}/apps?limit=1`, signal),
        api
          .get<Record<string, FlagResults>>(
            `/api/feature-flags/results?projectId=${projectId}`,
            signal,
          )
          .catch(() => ({}) as Record<string, FlagResults>),
      ]);
      return { project, flags, segments, results, livePublicKey: apps[0]?.publicKey ?? null };
    },
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load feature flags." },
  );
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
      } catch {
      }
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
