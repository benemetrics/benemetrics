import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useResource } from "./use-resource";

/** A rule or grant row: its link count and its first 8 linked projects. */
interface ScopeRow {
  id: string;
  projectCount: number;
  projects: ProjectOption[];
  isEnabled: boolean;
  canWrite: boolean;
  updatedAt: string;
}

export interface PermissionRuleRecord extends ScopeRow {
  name: string;
  group: string;
}

export interface PermissionGrantRecord extends ScopeRow {
  identityId: string;
  label: string | null;
}

export interface ProjectOption {
  id: string;
  name: string;
}

// 50 fills the picker's list a few times over.
const PAGE_SIZE = 50;

/**
 * The fresher of a row and its reload: saves reload their row, and an older
 * reload answering last must not undo a newer one.
 */
export const fresher = <T extends ScopeRow>(row: T, fresh: T) =>
  row.id === fresh.id && fresh.updatedAt >= row.updatedAt ? fresh : row;

/** A search result; `linked` when the search names a rule or grant. */
export interface SearchedProject extends ProjectOption {
  linked?: boolean;
}

async function searchPage(
  query: string,
  source: string | undefined,
  last?: ProjectOption,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    q: query,
    limit: String(PAGE_SIZE),
    ...(source && { source }),
    ...(last && { cursor: last.id, cursorName: last.name }),
  });
  const projects = await api.get<SearchedProject[]>(`/api/projects/search?${params}`, signal);
  return { projects, more: projects.length === PAGE_SIZE };
}

/**
 * Every project whose name starts with `query` (all of them when it is
 * empty), in name order, one page at a time: `loadMore` appends the next.
 * With a `source` (a rule or grant id) each project says whether it links it.
 */
export function useProjectSearch(query: string, source?: string) {
  const resource = useResource(
    (signal) => searchPage(query, source, undefined, signal),
    [query, source],
    { fallbackError: "Failed to search projects." },
  );
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const last = data?.more && data.projects.at(-1);
    if (!last) return;
    const next = await searchPage(query, source, last);
    // Appended only to the page it continues: a repeated call, or a page of
    // an older query, finds another last row and is dropped.
    mutate((current) =>
      current.projects.at(-1)?.id === last.id
        ? { projects: [...current.projects, ...next.projects], more: next.more }
        : current,
    );
  }, [data, mutate, query, source]);
  return { ...resource, loadMore };
}

async function linkedPage(
  path: string,
  cursor: string,
  signal?: AbortSignal,
): Promise<{ projects: SearchedProject[]; more: boolean }> {
  const projects = await api.get<SearchedProject[]>(
    `${path}?limit=${PAGE_SIZE}${cursor && `&cursor=${cursor}`}`,
    signal,
  );
  return {
    projects: projects.map((project) => ({ ...project, linked: true })),
    more: projects.length === PAGE_SIZE,
  };
}

/**
 * Every project a rule or grant links (`path`, its projects route), in
 * link order (project id), one page at a time.
 */
export function useLinkedProjects(path: string) {
  const resource = useResource((signal) => linkedPage(path, "", signal), [path], {
    fallbackError: "Failed to load the linked projects.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.projects.at(-1)?.id;
    if (!cursor) return;
    const next = await linkedPage(path, cursor);
    mutate((current) =>
      current.projects.at(-1)?.id === cursor
        ? { projects: [...current.projects, ...next.projects], more: next.more }
        : current,
    );
  }, [data, mutate, path]);
  return { ...resource, loadMore };
}

async function rulesPage(cursor: string, signal?: AbortSignal) {
  const rules = await api.get<PermissionRuleRecord[]>(
    `/api/permissions/rules?limit=${PAGE_SIZE}${cursor && `&cursor=${cursor}`}`,
    signal,
  );
  return { rules, more: rules.length === PAGE_SIZE };
}

/** The group rules, newest first, one page at a time. */
export function useRules() {
  const resource = useResource((signal) => rulesPage("", signal), [], {
    fallbackError: "Failed to load the groups.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.rules.at(-1)?.id;
    if (!cursor) return;
    const next = await rulesPage(cursor);
    mutate((current) =>
      current.rules.at(-1)?.id === cursor
        ? { rules: [...current.rules, ...next.rules], more: next.more }
        : current,
    );
  }, [data, mutate]);
  return { ...resource, loadMore };
}

async function grantsPage(query: string, last?: PermissionGrantRecord, signal?: AbortSignal) {
  const params = new URLSearchParams({
    q: query,
    limit: String(PAGE_SIZE),
    ...(last && { cursor: last.id, cursorIdentity: last.identityId }),
  });
  const grants = await api.get<PermissionGrantRecord[]>(`/api/permissions/grants?${params}`, signal);
  return { grants, more: grants.length === PAGE_SIZE };
}

/**
 * Every grant whose identity starts with `query` (all of them when it is
 * empty), in identity order, one page at a time.
 */
export function useGrantSearch(query: string) {
  const resource = useResource((signal) => grantsPage(query, undefined, signal), [query], {
    fallbackError: "Failed to search the users.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const last = data?.more && data.grants.at(-1);
    if (!last) return;
    const next = await grantsPage(query, last);
    mutate((current) =>
      current.grants.at(-1)?.id === last.id
        ? { grants: [...current.grants, ...next.grants], more: next.more }
        : current,
    );
  }, [data, mutate, query]);
  return { ...resource, loadMore };
}

export type TtlUnit = "day" | "week" | "month" | "year";

export interface EventsTtl {
  amount: number;
  unit: TtlUnit;
}

interface EventsTtlResponse {
  events: {
    table: string;
    expression: string;
    interval: EventsTtl | null;
  };
}

export interface SaveTtlResult {
  events: EventsTtlResponse["events"];
  s3Error?: string;
}

export function useEventsRetention() {
  const [ttl, setTtl] = useState<EventsTtl | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [s3Error, setS3Error] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);
    setS3Error(null);
    void api
      .get<EventsTtlResponse>("/api/settings/events-ttl", controller.signal)
      .then((response) => {
        if (!alive) return;
        setTtl(response.events.interval);
      })
      .catch((cause: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "Failed to load event TTL.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [reloadKey]);

  const save = useCallback(async (next: EventsTtl): Promise<SaveTtlResult> => {
    const result = await api.put<SaveTtlResult>("/api/settings/events-ttl", next);
    setTtl(result.events.interval);
    setS3Error(result.s3Error ?? null);
    return result;
  }, []);

  return { ttl, loading, error, s3Error, save, reload };
}
