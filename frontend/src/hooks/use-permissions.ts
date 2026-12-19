import { useCallback, useEffect, useState } from "react";
import { abortable, call, client, type Data } from "@/lib/client";
import { useResource } from "./use-resource";

export type PermissionRuleRecord = Data<typeof client.api.permissions.rules.get>[number];

export type PermissionGrantRecord = Data<typeof client.api.permissions.grants.get>[number];

export type ProjectOption = PermissionRuleRecord["projects"][number];

// 50 fills the picker's list a few times over.
const PAGE_SIZE = 50;

/**
 * The fresher of a row and its reload: saves reload their row, and an older
 * reload answering last must not undo a newer one.
 */
export const fresher = <T extends { id: string; updatedAt: string }>(row: T, fresh: T) =>
  row.id === fresh.id && fresh.updatedAt >= row.updatedAt ? fresh : row;

/** A search result; `linked` when the search names a rule or grant. */
export type SearchedProject = Data<typeof client.api.projects.search.get>[number];

async function searchPage(
  query: string,
  source: string | undefined,
  last?: ProjectOption,
  signal?: AbortSignal,
) {
  const projects = await call(
    client.api.projects.search.get({
      query: {
        q: query,
        limit: String(PAGE_SIZE),
        ...(source && { source }),
        ...(last && { cursor: last.id, cursorName: last.name }),
      },
      ...abortable(signal),
    }),
  );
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

export type ScopeKind = "rules" | "grants";

async function linkedPage(
  kind: ScopeKind,
  id: string,
  cursor: string,
  signal?: AbortSignal,
): Promise<{ projects: SearchedProject[]; more: boolean }> {
  const projects = await call(
    client.api.permissions[kind]({ id }).projects.get({
      query: { limit: String(PAGE_SIZE), ...(cursor && { cursor }) },
      ...abortable(signal),
    }),
  );
  return {
    projects: projects.map((project) => ({ ...project, linked: true })),
    more: projects.length === PAGE_SIZE,
  };
}

/**
 * Every project a rule or grant links, in link order (project id), one page
 * at a time.
 */
export function useLinkedProjects(kind: ScopeKind, id: string) {
  const resource = useResource((signal) => linkedPage(kind, id, "", signal), [kind, id], {
    fallbackError: "Failed to load the linked projects.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.projects.at(-1)?.id;
    if (!cursor) return;
    const next = await linkedPage(kind, id, cursor);
    mutate((current) =>
      current.projects.at(-1)?.id === cursor
        ? { projects: [...current.projects, ...next.projects], more: next.more }
        : current,
    );
  }, [data, mutate, kind, id]);
  return { ...resource, loadMore };
}

async function rulesPage(cursor: string, signal?: AbortSignal) {
  const rules = await call(
    client.api.permissions.rules.get({
      query: { limit: String(PAGE_SIZE), ...(cursor && { cursor }) },
      ...abortable(signal),
    }),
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
  const grants = await call(
    client.api.permissions.grants.get({
      query: {
        q: query,
        limit: String(PAGE_SIZE),
        ...(last && { cursor: last.id, cursorIdentity: last.identityId }),
      },
      ...abortable(signal),
    }),
  );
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

type EventsTtlResponse = Data<(typeof client.api.settings)["events-ttl"]["get"]>;

type EventsTtl = NonNullable<EventsTtlResponse["events"]["interval"]>;

export type TtlUnit = EventsTtl["unit"];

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
    void call(client.api.settings["events-ttl"].get(abortable(controller.signal)))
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

  const save = useCallback(async (next: EventsTtl) => {
    const result = await call(client.api.settings["events-ttl"].put(next));
    setTtl(result.events.interval);
    setS3Error(result.s3Error ?? null);
    return result;
  }, []);

  return { ttl, loading, error, s3Error, save, reload };
}
