import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { ProjectRecord } from "@/hooks/use-projects";
import { useResource } from "@/hooks/use-resource";
import type { FeatureFlagStatus, FlagResults } from "shared/feature-flags";

// Flags and segments load page by page separately from the header.
export function useProjectFlags(projectId: string | undefined) {
  return useResource(
    async (signal) => {
      const [project, counts] = await Promise.all([
        api.get<ProjectRecord>(`/api/projects/${projectId}`, signal),
        api.get<Array<{ status: FeatureFlagStatus; count: number }>>(
          `/api/projects/${projectId}/feature-flags/counts`,
          signal,
        ),
      ]);
      return { project, counts };
    },
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load feature flags." },
  );
}

// Refresh the selected flag as measurements arrive in ClickHouse.
export function useFlagResults(projectId: string, flagId: string, updatedAt: string) {
  const { data, reload } = useResource(
    (signal) =>
      api.get<FlagResults>(`/api/projects/${projectId}/feature-flags/${flagId}/results`, signal),
    [projectId, flagId, updatedAt],
  );
  // A background tab does not poll ClickHouse.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, 30_000);
    return () => clearInterval(timer);
  }, [projectId, flagId, reload]);
  return data ?? undefined;
}

export function useFlagWinners(projectId: string, flags: Array<{ id: string; updatedAt: string }>) {
  const [winners, setWinners] = useState<Record<string, string>>({});
  const flagIds = flags.map((flag) => flag.id).join(",");
  const versions = flags.map((flag) => flag.updatedAt).join(",");
  // The previous winners stay on screen until the refetch replaces them, so
  // an edit or a filter change does not blank every trophy.
  useEffect(() => {
    if (!flagIds) return;
    const controller = new AbortController();
    const ids = flagIds.split(",");
    const load = async () => {
      try {
        const pages = await Promise.all(
          Array.from({ length: Math.ceil(ids.length / 50) }, (_, index) => {
            const query = new URLSearchParams({
              ids: ids.slice(index * 50, (index + 1) * 50).join("|"),
            });
            return api.get<Record<string, string>>(
              `/api/projects/${projectId}/feature-flags/winners?${query}`,
              controller.signal,
            );
          }),
        );
        if (!controller.signal.aborted) setWinners(Object.assign({}, ...pages));
      } catch {
        // Keep the flag list usable when results are unavailable.
      }
    };
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 30_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [projectId, flagIds, versions]);
  return winners;
}
