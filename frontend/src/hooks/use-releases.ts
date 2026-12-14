import { useState } from "react";
import { api } from "@/lib/api";
import { lastDayByHour } from "@/lib/time";
import { useResource } from "./use-resource";

export interface ReleaseSummary {
  version: string;
  firstSeen: string;
  lastSeen: string;
  eventCount: number;
  issueCount: number;
  newIssueCount: number;
  regressedIssueCount: number;
  unresolvedIssueCount: number;
  userCount: number;
  fatalCount: number;
  environments: string[];
  replayCount: number;
  sessionCount: number;
  crashedSessionCount: number;
  trend: number[];
}

type ReleaseResponse = Omit<ReleaseSummary, "trend"> & {
  trend: Array<{ bucketStart: string; count: number }>;
};

interface ReleasePage {
  data: ReleaseResponse[];
  nextCursor: string | null;
}

export function useReleases(appId: string | undefined) {
  const [moreError, setMoreError] = useState<{ appId: string | undefined; message: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState<string | undefined>();
  const resource = useResource(
    async (signal) => {
      const page = await api.get<ReleasePage>(`/api/apps/${appId}/releases`, signal);
      return { appId, data: page.data.map((release) => ({ ...release, trend: lastDayByHour(release.trend) })), nextCursor: page.nextCursor };
    },
    [appId],
    { enabled: !!appId, fallbackError: "Failed to load releases." },
  );
  const loadMore = async () => {
    const currentPage = resource.data;
    const cursor = currentPage && currentPage.appId === appId && currentPage.nextCursor;
    if (!cursor) return;
    setLoadingMore(appId);
    setMoreError(null);
    try {
      const page = await api.get<ReleasePage>(`/api/apps/${appId}/releases?cursor=${encodeURIComponent(cursor)}`);
      resource.mutate((current) => current.appId === appId && current.nextCursor === cursor
        ? { ...current, data: [...current.data, ...page.data.map((release) => ({ ...release, trend: lastDayByHour(release.trend) }))], nextCursor: page.nextCursor }
        : current);
    } catch (error) {
      setMoreError({ appId, message: error instanceof Error ? error.message : "Failed to load more releases." });
    } finally {
      setLoadingMore((current) => current === appId ? undefined : current);
    }
  };
  const currentPage = resource.data;
  return { ...resource, data: currentPage && currentPage.appId === appId ? currentPage.data : null, nextCursor: currentPage && currentPage.appId === appId ? currentPage.nextCursor : null, loadMore, loadingMore: !!appId && loadingMore === appId, moreError: moreError && moreError.appId === appId ? moreError.message : null };
}

export function useReleaseTotals(appId: string | undefined) {
  const resource = useResource(
    async (signal) => ({ appId, ...(await api.get<{ active: number; dead: number; eventCount: number }>(`/api/apps/${appId}/releases/totals`, signal)) }),
    [appId],
    { enabled: !!appId, fallbackError: "Failed to load release totals." },
  );
  return { ...resource, data: resource.data?.appId === appId ? resource.data : null };
}

// Sessions and crashed sessions over the app's active releases. Tagged with
// the app, so a page switching apps never shows the previous app's figure.
export interface CrashFree {
  sessionCount: number;
  crashedSessionCount: number;
}

export function useCrashFree(appId: string | undefined, enabled: boolean) {
  return useResource<CrashFree & { appId: string }>(
    async (signal) => ({
      appId: appId!,
      ...(await api.get<CrashFree>(`/api/apps/${appId!}/crash-free`, signal)),
    }),
    [appId],
    { enabled: enabled && !!appId, fallbackError: "Failed to load crash-free sessions." },
  );
}
