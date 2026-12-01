import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { StoredEventRecord } from "@/lib/event-view";

const EVENT_PAGE_SIZE = 20;

export function useAppEvents(appId: string | undefined, since: string | undefined, enabled = true) {
  const [events, setEvents] = useState<StoredEventRecord[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    if (!appId) {
      setNotFound(true);
      setLoading(false);
      return;
    }
    if (!enabled) {
      setEvents([]);
      setHasMore(false);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);
    setNotFound(false);
    const params = new URLSearchParams({ limit: String(EVENT_PAGE_SIZE) });
    if (since) params.set("since", since);
    void api
      .get<{ data: StoredEventRecord[] }>(
        `/api/apps/${appId}/events?${params.toString()}`,
        controller.signal,
      )
      .then((page) => {
        if (!alive) return;
        setEvents(page.data);
        setHasMore(page.data.length === EVENT_PAGE_SIZE);
      })
      .catch((cause: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setEvents([]);
        setHasMore(false);
        if (cause instanceof ApiError && cause.status === 404) setNotFound(true);
        else setError(cause instanceof Error ? cause.message : "Failed to load events.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [appId, since, enabled, reloadKey]);

  const loadMore = useCallback(async () => {
    if (!appId || !hasMore || loadingMore) return;
    const last = events.at(-1);
    if (!last) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        limit: String(EVENT_PAGE_SIZE),
        cursor: last.id,
      });
      if (since) params.set("since", since);
      const page = await api.get<{ data: StoredEventRecord[] }>(
        `/api/apps/${appId}/events?${params.toString()}`,
      );
      setEvents((current) => [...current, ...page.data]);
      setHasMore(page.data.length === EVENT_PAGE_SIZE);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to load more events.");
    } finally {
      setLoadingMore(false);
    }
  }, [appId, since, events, hasMore, loadingMore]);

  const prepend = useCallback((record: StoredEventRecord) => {
    setEvents((current) =>
      current.some((event) => event.id === record.id) ? current : [record, ...current],
    );
  }, []);

  return {
    events,
    notFound,
    loading,
    loadingMore,
    error,
    hasMore,
    reload,
    loadMore,
    prepend,
  };
}
