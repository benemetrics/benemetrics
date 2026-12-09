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

/** A project's counts. It holds any number of apps, listed a page at a time. */
interface ProjectCounts extends ProjectRecord {
  appCount: number;
  openIssues: number;
  events24h: number;
}

/** A projects page card: the counts and the names of the first 8 apps. */
type ProjectCard = ProjectCounts & { apps: { id: string; name: string }[] };

export interface AppOverview extends Pick<AppRecord, "id" | "name" | "platform"> {
  openIssues: number;
  release: string;
}

export function useProjectDetail(projectId: string | undefined) {
  return useResource(
    (signal) =>
      api.get<ProjectCounts & { flags: number }>(`/api/projects/${projectId}/overview`, signal),
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load project." },
  );
}

// 24 fills whole rows of the two- and three-column grids.
const PAGE_SIZE = 24;

async function overviewPage(cursor: string, signal?: AbortSignal) {
  const { projects, events } = await api.get<{
    projects: Omit<ProjectCard, "events24h">[];
    events: { projectId: string; events24h: number }[];
  }>(`/api/projects/overview?limit=${PAGE_SIZE}${cursor && `&cursor=${cursor}`}`, signal);
  const events24h = new Map(events.map((row) => [row.projectId, row.events24h]));
  return {
    projects: projects.map((project) => ({
      ...project,
      events24h: events24h.get(project.id) ?? 0,
    })),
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

const APPS_PAGE_SIZE = 48;

/** A page of a project's apps, joined to their releases (by app id). */
async function appsPage(projectId: string, cursor: string, signal?: AbortSignal) {
  const { apps, releases } = await api.get<{
    apps: Omit<AppOverview, "release">[];
    releases: { appId: string; release: string }[];
  }>(
    `/api/projects/${projectId}/overview/apps?limit=${APPS_PAGE_SIZE}${cursor && `&cursor=${cursor}`}`,
    signal,
  );
  const release = new Map(releases.map((row) => [row.appId, row.release]));
  return {
    apps: apps.map((app) => ({ ...app, release: release.get(app.id) ?? "" })),
    more: apps.length === APPS_PAGE_SIZE,
  };
}

/** A project's apps, oldest first, one page at a time: `loadMore` appends the next. */
export function useProjectApps(projectId: string | undefined) {
  const resource = useResource((signal) => appsPage(projectId!, "", signal), [projectId], {
    enabled: !!projectId,
    fallbackError: "Failed to load the apps.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.apps.at(-1)?.id;
    if (!cursor || !projectId) return;
    const next = await appsPage(projectId, cursor);
    // Appended only to the page it continues, as for the projects page.
    mutate((current) =>
      current.apps.at(-1)?.id === cursor
        ? { apps: [...current.apps, ...next.apps], more: next.more }
        : current,
    );
  }, [data, mutate, projectId]);
  return { ...resource, loadMore };
}
