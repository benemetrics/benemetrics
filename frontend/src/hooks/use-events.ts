import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import { abortable, call, client } from "@/lib/client";
import type { Level } from "@/lib/data";
import type { StoredEventRecord } from "@/lib/event-view";
import { useResource } from "@/hooks/use-resource";

const EVENT_PAGE_SIZE = 20;

export function useEvent(appId: string | undefined, eventId: string | undefined) {
  return useResource<StoredEventRecord>(
    (signal) =>
      call(
        client.api
          .apps({ appId: appId! })
          .events({ eventId: encodeURIComponent(eventId!) })
          .get(abortable(signal)),
      ),
    [appId, eventId],
    { enabled: !!appId && !!eventId, fallbackError: "Failed to load the event." },
  );
}

export function useAppEvents(
  appId: string | undefined,
  filter: { since?: string; until?: string; level?: Level },
  enabled = true,
) {
  const [events, setEvents] = useState<Array<StoredEventRecord & { live?: true }>>([]);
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
    void call(
      client.api.apps({ appId }).events.get({
        query: { limit: String(EVENT_PAGE_SIZE), ...filter },
        ...abortable(controller.signal),
      }),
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
  }, [appId, filter.since, filter.until, filter.level, enabled, reloadKey]);

  const loadMore = useCallback(async () => {
    if (!appId || !hasMore || loadingMore) return;
    const last = events.at(-1);
    if (!last) return;
    setLoadingMore(true);
    try {
      const page = await call(
        client.api.apps({ appId }).events.get({
          query: {
            limit: String(EVENT_PAGE_SIZE),
            cursor: last.id,
            before: last.receivedAt,
            ...filter,
          },
        }),
      );
      setEvents((current) => [...current, ...page.data]);
      setHasMore(page.data.length === EVENT_PAGE_SIZE);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to load more events.");
    } finally {
      setLoadingMore(false);
    }
  }, [appId, filter.since, filter.until, filter.level, events, hasMore, loadingMore]);

  // Adds a live event on top, once.
  const prepend = useCallback((record: StoredEventRecord) => {
    setEvents((current) =>
      current.some((event) => event.id === record.id && event.receivedAt === record.receivedAt) ? current : [{ ...record, live: true }, ...current],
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
