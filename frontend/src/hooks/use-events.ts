import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { StoredEventRecord } from "@/lib/event-view";

const EVENT_PAGE_SIZE = 20;

/** `filter` is the query string of the list filters (since, until, level). */
export function useAppEvents(appId: string | undefined, filter: string, enabled = true) {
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
    void api
      .get<{ data: StoredEventRecord[] }>(
        `/api/apps/${appId}/events?limit=${EVENT_PAGE_SIZE}&${filter}`,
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
  }, [appId, filter, enabled, reloadKey]);

  const loadMore = useCallback(async () => {
    if (!appId || !hasMore || loadingMore) return;
    const last = events.at(-1);
    if (!last) return;
    setLoadingMore(true);
    try {
      const page = await api.get<{ data: StoredEventRecord[] }>(
        `/api/apps/${appId}/events?limit=${EVENT_PAGE_SIZE}&cursor=${encodeURIComponent(last.id)}&before=${encodeURIComponent(last.receivedAt)}&${filter}`,
      );
      setEvents((current) => [...current, ...page.data]);
      setHasMore(page.data.length === EVENT_PAGE_SIZE);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to load more events.");
    } finally {
      setLoadingMore(false);
    }
  }, [appId, filter, events, hasMore, loadingMore]);

  // Adds a live event on top, once.
  const prepend = useCallback((record: StoredEventRecord) => {
    setEvents((current) =>
      current.some((event) => event.id === record.id && event.receivedAt === record.receivedAt) ? current : [record, ...current],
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
