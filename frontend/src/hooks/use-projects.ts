import { useCallback } from "react";
import { api } from "@/lib/api";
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

// 24 fills whole rows of the two- and three-column grids.
const PAGE_SIZE = 24;

async function overviewPage(cursor: string, signal?: AbortSignal) {
  const rows = await api.get<ProjectOverview[]>(
    `/api/projects/overview?limit=${PAGE_SIZE}${cursor && `&cursor=${cursor}`}`,
    signal,
  );
  return { projects: rows.map(withStats), more: rows.length === PAGE_SIZE };
}

/** The projects page, one page at a time: `loadMore` appends the next. */
export function useProjectsOverview() {
  const resource = useResource((signal) => overviewPage("", signal), [], {
    fallbackError: "Failed to load projects.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.projects.at(-1)?.id;
    if (!cursor) return;
    const next = await overviewPage(cursor);
    // Appended only to the page it continues: a repeated call finds the list
    // already grown and drops its copy.
    mutate((current) =>
      current.projects.at(-1)?.id === cursor
        ? { projects: [...current.projects, ...next.projects], more: next.more }
        : current,
    );
  }, [data, mutate]);
  return { ...resource, loadMore };
}
