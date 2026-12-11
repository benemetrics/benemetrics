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

export function useReleases(appId: string | undefined) {
  return useResource<ReleaseSummary[]>(
    async (signal) =>
      (await api.get<ReleaseResponse[]>(`/api/apps/${appId!}/releases`, signal)).map(
        (release) => ({ ...release, trend: lastDayByHour(release.trend) }),
      ),
    [appId],
    { enabled: !!appId, fallbackError: "Failed to load releases." },
  );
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
