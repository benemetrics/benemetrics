import { useCallback, useEffect } from "react";
import { abortable, call, client, type Data } from "@/lib/client";
import { useResource } from "./use-resource";

/** A project with its counts. It holds any number of apps, listed a page at a time. */
export type ProjectCounts = Data<ReturnType<typeof client.api.projects>["get"]>;

/** An app as a project lists it, with its unresolved issues. */
export type ProjectApp = Data<ReturnType<typeof client.api.projects>["apps"]["get"]>[number];

export type KnownApp = ProjectApp & { projectName: string };

export function useProjectDetail(projectId: string | undefined) {
  return useResource(
    (signal) =>
      call(client.api.projects({ projectId: projectId! }).get(abortable(signal))),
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
  const {
    data, loading, notFound, error,
    reload,
  } = useResource(
    async (signal) => ({
      projectId,
      ...(await call(
        client.api.projects({ projectId: projectId! }).duplication.get(abortable(signal)),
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
      call(
        client.api.projects({ projectId }).events.count.get({
          query: { since: new Date(Date.now() - 86_400_000).toISOString() },
          ...abortable(signal),
        }),
      ),
    [projectId],
    { fallbackError: "Failed to load the events." },
  );
}

/** The latest release of each app of a page, by app id; none for an empty page. */
export function useAppReleases(projectId: string, apps: { id: string }[]) {
  const appIds = apps.map(({ id }) => id);
  return useResource(
    async (signal) =>
      new Map(
        (
          await call(
            client.api.projects({ projectId }).releases.get({
              query: { appIds },
              ...abortable(signal),
            }),
          )
        ).map((row) => [row.appId, row]),
      ),
    [projectId, appIds.join("&")],
    { enabled: apps.length > 0, fallbackError: "Failed to load the releases." },
  );
}

// 24 fills whole rows of the two- and three-column grids.
const PAGE_SIZE = 24;

async function projectsPage(cursor: string, signal?: AbortSignal) {
  const projects = await call(
    client.api.projects.get({
      query: { limit: PAGE_SIZE, ...(cursor && { cursor }) },
      ...abortable(signal),
    }),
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
  const apps = await call(
    client.api.projects({ projectId }).apps.get({
      query: { limit: APPS_PAGE_SIZE, ...(cursor && { cursor }) },
      ...abortable(signal),
    }),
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

export function useProjectAiApps(projectId: string) {
  return useResource(
    (signal) =>
      call(client.api.projects({ projectId }).apps.get({ query: { platform: "ai" }, ...abortable(signal) })),
    [projectId],
    { fallbackError: "Failed to load the AI apps." },
  );
}

export function useProjectTrackerLink(projectId: string | undefined, enabled = true) {
  const resource = useResource(
    (signal) => call(client.api.projects({ projectId: projectId! })["tracker-link"].get(abortable(signal))),
    [projectId, enabled],
    { enabled: !!projectId && enabled },
  );
  return {
    link: resource.notFound || resource.error ? null : resource.data,
    loading: resource.loading,
    reload: resource.reload,
  };
}

export function useTrackerOptions(projectId: string | undefined, enabled: boolean) {
  const resource = useResource(
    (signal) => call(client.api.projects({ projectId: projectId! })["tracker-options"].get(abortable(signal))),
    [projectId, enabled],
    { enabled: !!projectId && enabled, fallbackError: "Failed to load the tracker's projects." },
  );
  return { options: resource.data ?? [], error: resource.error };
}
