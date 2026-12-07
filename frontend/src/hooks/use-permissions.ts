import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useResource } from "./use-resource";

const PAGE_SIZE = 100;

export interface PermissionRuleRecord {
  id: string;
  name: string;
  group: string;
  projects: ProjectOption[];
  isEnabled: boolean;
  canWrite: boolean;
  updatedAt: string;
}

export interface PermissionGrantRecord {
  id: string;
  identityId: string;
  label: string | null;
  projects: ProjectOption[];
  isEnabled: boolean;
  canWrite: boolean;
  updatedAt: string;
}

export interface ProjectOption {
  id: string;
  name: string;
}

// 50 fills the picker's list a few times over.
const SEARCH_PAGE_SIZE = 50;

async function searchPage(query: string, last?: ProjectOption, signal?: AbortSignal) {
  const params = new URLSearchParams({
    q: query,
    limit: String(SEARCH_PAGE_SIZE),
    ...(last && { cursor: last.id, cursorName: last.name }),
  });
  const projects = await api.get<ProjectOption[]>(`/api/projects/search?${params}`, signal);
  return { projects, more: projects.length === SEARCH_PAGE_SIZE };
}

/**
 * Every project whose name starts with `query` (all of them when it is
 * empty), in name order, one page at a time: `loadMore` appends the next.
 */
export function useProjectSearch(query: string) {
  const resource = useResource((signal) => searchPage(query, undefined, signal), [query], {
    fallbackError: "Failed to search projects.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const last = data?.more && data.projects.at(-1);
    if (!last) return;
    const next = await searchPage(query, last);
    // Appended only to the page it continues: a repeated call, or a page of
    // an older query, finds another last row and is dropped.
    mutate((current) =>
      current.projects.at(-1)?.id === last.id
        ? { projects: [...current.projects, ...next.projects], more: next.more }
        : current,
    );
  }, [data, mutate, query]);
  return { ...resource, loadMore };
}

export function usePermissions() {
  const [rules, setRules] = useState<PermissionRuleRecord[]>([]);
  const [grants, setGrants] = useState<PermissionGrantRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);
    void Promise.all([
      api.get<PermissionRuleRecord[]>(
        `/api/permissions/rules?limit=${PAGE_SIZE}`,
        controller.signal,
      ),
      api.get<PermissionGrantRecord[]>(
        `/api/permissions/grants?limit=${PAGE_SIZE}`,
        controller.signal,
      ),
    ])
      .then(([ruleRows, grantRows]) => {
        if (!alive) return;
        setRules(ruleRows);
        setGrants(grantRows);
      })
      .catch((cause: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "Failed to load permissions.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [reloadKey]);

  return { rules, grants, error, loading, reload };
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
