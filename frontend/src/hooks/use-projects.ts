import { api, ApiError } from "@/lib/api";
import { fetchAllPages } from "@/lib/pagination";
import { lastDayByHour } from "@/lib/time";
import type { AppRecord } from "./use-apps";
import { useResource } from "./use-resource";

export interface ProjectRecord {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  canWrite?: boolean;
}

export interface AppOverview extends AppRecord {
  openIssues: number;
  events24h: number;
  release: string;
  sessionCount: number;
  crashedSessionCount: number;
  trend: number[];
}

export interface ProjectDetail extends ProjectRecord {
  apps: AppOverview[];
  openIssues: number;
  events24h: number;
  flags: number;
}

interface ProjectStats {
  flags: number;
  openIssues: { appId: string; count: number }[];
  events: {
    appId: string;
    events24h: number;
    release: string;
    sessionCount: number;
    crashedSessionCount: number;
    trend: Array<{ bucketStart: string; count: number }>;
  }[];
}

async function withStats(
  id: string,
  project: ProjectRecord | Promise<ProjectRecord>,
  signal: AbortSignal,
): Promise<ProjectDetail> {
  const [record, apps, stats] = await Promise.all([
    project,
    fetchAllPages<AppRecord>(`/api/projects/${id}/apps`, signal, (app) => app.id),
    api.get<ProjectStats>(`/api/projects/${id}/stats`, signal),
  ]);
  const overviews = apps.map((app) => {
    const events = stats.events.find((row) => row.appId === app.id);
    return {
      ...app,
      openIssues: stats.openIssues.find((row) => row.appId === app.id)?.count ?? 0,
      events24h: events?.events24h ?? 0,
      release: events?.release ?? "",
      sessionCount: events?.sessionCount ?? 0,
      crashedSessionCount: events?.crashedSessionCount ?? 0,
      trend: lastDayByHour(events?.trend ?? []),
    };
  });
  return {
    ...record,
    apps: overviews,
    openIssues: overviews.reduce((sum, app) => sum + app.openIssues, 0),
    events24h: overviews.reduce((sum, app) => sum + app.events24h, 0),
    flags: stats.flags,
  };
}

export function useProjectDetail(projectId: string | undefined) {
  return useResource<ProjectDetail>(
    (signal) =>
      withStats(projectId!, api.get<ProjectRecord>(`/api/projects/${projectId}`, signal), signal),
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load project." },
  );
}

export function useProjectsOverview() {
  return useResource<ProjectDetail[]>(
    async (signal) => {
      const list = await fetchAllPages<ProjectRecord>("/api/projects", signal, (p) => p.id);
      const details = await Promise.all(
        list.map((project) =>
          withStats(project.id, project, signal).catch((cause) => {
            if (cause instanceof ApiError && cause.status === 404) return null;
            throw cause;
          }),
        ),
      );
      return details.filter((detail) => detail !== null);
    },
    [],
    { fallbackError: "Failed to load projects." },
  );
}
