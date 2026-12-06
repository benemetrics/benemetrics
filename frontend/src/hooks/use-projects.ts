import { api } from "@/lib/api";
import { fetchAllPages } from "@/lib/pagination";
import type { AppRecord } from "./use-apps";
import { useResource } from "./use-resource";

export interface ProjectRecord {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  canWrite?: boolean;
}

export interface AppOverview extends Pick<AppRecord, "id" | "name" | "platform"> {
  openIssues: number;
  events24h: number;
  release: string;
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
  events: { appId: string; events24h: number; release: string }[];
}

function withStats(
  record: ProjectRecord,
  apps: Pick<AppRecord, "id" | "name" | "platform">[],
  stats: ProjectStats,
): ProjectDetail {
  const overviews = apps.map((app) => {
    const events = stats.events.find((row) => row.appId === app.id);
    return {
      ...app,
      openIssues: stats.openIssues.find((row) => row.appId === app.id)?.count ?? 0,
      events24h: events?.events24h ?? 0,
      release: events?.release ?? "",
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
    async (signal) => {
      const [record, apps, stats] = await Promise.all([
        api.get<ProjectRecord>(`/api/projects/${projectId}`, signal),
        fetchAllPages<AppRecord>(`/api/projects/${projectId}/apps`, signal, (app) => app.id),
        api.get<ProjectStats>(`/api/projects/${projectId}/stats`, signal),
      ]);
      return withStats(record, apps, stats);
    },
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load project." },
  );
}

type ProjectOverview = ProjectRecord &
  ProjectStats & { apps: Pick<AppRecord, "id" | "name" | "platform">[] };

export function useProjectsOverview() {
  return useResource<ProjectDetail[]>(
    async (signal) =>
      (await fetchAllPages<ProjectOverview>("/api/projects/overview", signal, (p) => p.id)).map(
        ({ apps, flags, openIssues, events, ...record }) =>
          withStats(record, apps, { flags, openIssues, events }),
      ),
    [],
    { fallbackError: "Failed to load projects." },
  );
}
