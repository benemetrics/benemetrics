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

interface ProjectOverview extends ProjectRecord {
  apps: Pick<AppRecord, "id" | "name" | "platform">[];
  flags: number;
  openIssues: { appId: string; count: number }[];
  events: { appId: string; events24h: number; release: string }[];
}

function withStats({ apps, flags, openIssues, events, ...record }: ProjectOverview): ProjectDetail {
  const overviews = apps.map((app) => {
    const stats = events.find((row) => row.appId === app.id);
    return {
      ...app,
      openIssues: openIssues.find((row) => row.appId === app.id)?.count ?? 0,
      events24h: stats?.events24h ?? 0,
      release: stats?.release ?? "",
    };
  });
  return {
    ...record,
    apps: overviews,
    openIssues: overviews.reduce((sum, app) => sum + app.openIssues, 0),
    events24h: overviews.reduce((sum, app) => sum + app.events24h, 0),
    flags,
  };
}

export function useProjectDetail(projectId: string | undefined) {
  return useResource<ProjectDetail>(
    async (signal) =>
      withStats(await api.get<ProjectOverview>(`/api/projects/${projectId}/overview`, signal)),
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load project." },
  );
}

export function useProjectsOverview() {
  return useResource<ProjectDetail[]>(
    async (signal) =>
      (await fetchAllPages<ProjectOverview>("/api/projects/overview", signal, (p) => p.id)).map(
        withStats,
      ),
    [],
    { fallbackError: "Failed to load projects." },
  );
}
