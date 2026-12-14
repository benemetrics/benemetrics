import { useCallback, useEffect } from "react";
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

/** A project with its counts. It holds any number of apps, listed a page at a time. */
export interface ProjectCounts extends ProjectRecord {
  appCount: number;
  openIssues: number;
  flags: number;
}

/** An app as a project lists it, with its unresolved issues. */
export type ProjectApp = AppRecord & { openIssues: number };

export function useProjectDetail(projectId: string | undefined) {
  return useResource(
    (signal) => api.get<ProjectCounts>(`/api/projects/${projectId}`, signal),
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load project." },
  );
}

/**
 * A copy's duplication progress, read again every 2 s while its job runs.
 * `progress` while copying; `done` once a copy seen in progress finished
 * (its route answers 404, and the last progress is kept). A project not
 * being copied is neither. The data carries its project id: it outlives a
 * change of project until the new one answers.
 */
export function useDuplication(projectId: string | undefined) {
  const { data, loading, notFound, error, reload } = useResource(
    async (signal) => ({
      projectId,
      ...(await api.get<{ copied: number; remaining: number }>(
        `/api/projects/${projectId}/duplication`,
        signal,
      )),
    }),
    [projectId],
    { enabled: !!projectId, fallbackError: "Failed to load the copy's progress." },
  );
  const seen = data?.projectId === projectId ? data : null;
  const copying = !!seen && !notFound;
  useEffect(() => {
    if ((!copying && !error) || loading) return;
    const timer = setTimeout(reload, 2_000);
    return () => clearTimeout(timer);
  }, [copying, error, loading, reload]);
  return { progress: copying ? seen : null, done: !!seen && notFound };
}

/** The project's events of the last 24 hours. */
export function useProjectEvents(projectId: string) {
  return useResource(
    (signal) =>
      api.get<{ count: number }>(
        `/api/projects/${projectId}/events/count?since=${new Date(Date.now() - 86_400_000).toISOString()}`,
        signal,
      ),
    [projectId],
    { fallbackError: "Failed to load the events." },
  );
}

/** The latest release of each app of a page, by app id; none for an empty page. */
export function useAppReleases(projectId: string, apps: { id: string }[]) {
  const query = apps.map(({ id }) => `appIds=${id}`).join("&");
  return useResource(
    async (signal) =>
      new Map(
        (
          await api.get<{ appId: string; release: string; sessionCount: number; crashedSessionCount: number; trend: { bucketStart: string; count: number }[] }[]>(
            `/api/projects/${projectId}/releases?${query}`,
            signal,
          )
        ).map((row) => [row.appId, row]),
      ),
    [projectId, query],
    { enabled: apps.length > 0, fallbackError: "Failed to load the releases." },
  );
}

// 24 fills whole rows of the two- and three-column grids.
const PAGE_SIZE = 24;

async function projectsPage(cursor: string, signal?: AbortSignal) {
  const projects = await api.get<ProjectCounts[]>(
    `/api/projects?limit=${PAGE_SIZE}${cursor && `&cursor=${cursor}`}`,
    signal,
  );
  return { projects, more: projects.length === PAGE_SIZE };
}

/** The projects page, one page at a time: `loadMore` appends the next. */
export function useProjects() {
  const resource = useResource((signal) => projectsPage("", signal), [], {
    fallbackError: "Failed to load projects.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.projects.at(-1)?.id;
    if (!cursor) return;
    const next = await projectsPage(cursor);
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

/** A page of a project's apps, kept apart: each page loads its own releases. */
async function appsPage(projectId: string, cursor: string, signal?: AbortSignal) {
  const apps = await api.get<ProjectApp[]>(
    `/api/projects/${projectId}/apps?limit=${APPS_PAGE_SIZE}${cursor && `&cursor=${cursor}`}`,
    signal,
  );
  return { pages: [apps], more: apps.length === APPS_PAGE_SIZE };
}

/** A project's apps, oldest first, one page at a time: `loadMore` appends the next. */
export function useProjectApps(projectId: string) {
  const resource = useResource((signal) => appsPage(projectId, "", signal), [projectId], {
    fallbackError: "Failed to load the apps.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.pages.at(-1)?.at(-1)?.id;
    if (!cursor) return;
    const next = await appsPage(projectId, cursor);
    // Appended only to the page it continues, as for the projects page.
    mutate((current) =>
      current.pages.at(-1)?.at(-1)?.id === cursor
        ? { pages: [...current.pages, ...next.pages], more: next.more }
        : current,
    );
  }, [data, mutate, projectId]);
  return { ...resource, loadMore };
}
