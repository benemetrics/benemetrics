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
  apps: Pick<AppOverview, "id" | "name" | "platform" | "openIssues">[];
  flags: number;
}

/** An app's events in the last 24 hours and latest release, from ClickHouse. */
interface AppStats {
  appId: string;
  events24h: number;
  release: string;
}

/** Joins a project's apps to their stats (by app id) and sums them. */
function withStats(
  { apps, ...project }: ProjectOverview,
  stats: Map<string, AppStats>,
): ProjectDetail {
  const overviews = apps.map((app) => ({
    ...app,
    events24h: stats.get(app.id)?.events24h ?? 0,
    release: stats.get(app.id)?.release ?? "",
  }));
  return {
    ...project,
    apps: overviews,
    openIssues: overviews.reduce((sum, app) => sum + app.openIssues, 0),
    events24h: overviews.reduce((sum, app) => sum + app.events24h, 0),
  };
}

export function useProjectDetail(projectId: string | undefined) {
  return useResource<ProjectDetail>(
    async (signal) => {
      const { events, ...project } = await api.get<ProjectOverview & { events: AppStats[] }>(
        `/api/projects/${projectId}/overview`,
        signal,
      );
      return withStats(project, new Map(events.map((row) => [row.appId, row])));
    },
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load project." },
  );
}

// 24 fills whole rows of the two- and three-column grids.
const PAGE_SIZE = 24;

async function overviewPage(cursor: string, signal?: AbortSignal) {
  const { projects, events } = await api.get<{ projects: ProjectOverview[]; events: AppStats[] }>(
    `/api/projects/overview?limit=${PAGE_SIZE}${cursor && `&cursor=${cursor}`}`,
    signal,
  );
  const stats = new Map(events.map((row) => [row.appId, row]));
  return {
    projects: projects.map((project) => withStats(project, stats)),
    more: projects.length === PAGE_SIZE,
  };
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
