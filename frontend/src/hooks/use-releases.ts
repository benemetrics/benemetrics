import { api } from "@/lib/api";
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
    async (signal) => {
      const releases = await api.get<ReleaseResponse[]>(`/api/apps/${appId!}/releases`, signal);
      const hour = 3_600_000;
      const currentHour = Math.floor(Date.now() / hour) * hour;
      return releases.map((release) => {
        const counts = new Map(
          release.trend.map((bucket) => [Date.parse(bucket.bucketStart), bucket.count]),
        );
        return {
          ...release,
          trend: Array.from(
            { length: 24 },
            (_, i) => counts.get(currentHour - (23 - i) * hour) ?? 0,
          ),
        };
      });
    },
    [appId],
    { enabled: !!appId, fallbackError: "Failed to load releases." },
  );
}
