import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";

const PAGE_SIZE = 20;

export interface AlertNotificationRecord {
  title: string;
  message: string;
  severity: string;
  ruleName: string;
  trigger: string;
  metric: string | null;
  value: number | null;
  threshold: number | null;
  appId: string | null;
  occurredAt: string;
}

export interface DeliveryChannelRecord {
  id: string;
  name: string;
  type: string;
}

export interface DeadLetterRecord {
  seq: number;
  notification: AlertNotificationRecord | null;
  channel: DeliveryChannelRecord | null;
  attempts: number;
  error: string;
  failedAt: string;
}

export function useDeadLetters() {
  const [items, setItems] = useState<DeadLetterRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);
    void api
      .get<DeadLetterRecord[]>(`/api/notifications/dlq?limit=${PAGE_SIZE}`, controller.signal)
      .then((rows) => {
        if (!alive) return;
        setItems(rows);
        setForbidden(false);
        setHasMore(rows.length === PAGE_SIZE);
      })
      .catch((cause: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setItems([]);
        setHasMore(false);
        if (cause instanceof ApiError && cause.status === 403) {
          setForbidden(true);
        } else {
          setError(cause instanceof Error ? cause.message : "Failed to load notifications.");
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [reloadKey]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    const last = items.at(-1);
    if (!last) return;
    setLoadingMore(true);
    try {
      const rows = await api.get<DeadLetterRecord[]>(
        `/api/notifications/dlq?limit=${PAGE_SIZE}&cursor=${last.seq}`,
      );
      setItems((current) => [...current, ...rows]);
      setHasMore(rows.length === PAGE_SIZE);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to load more notifications.");
    } finally {
      setLoadingMore(false);
    }
  }, [items, hasMore, loadingMore]);

  const resend = useCallback(
    async (seq: number) => {
      await api.post(`/api/notifications/dlq/${seq}/resend`);
      reload();
    },
    [reload],
  );

  const dismiss = useCallback(
    async (seq: number) => {
      await api.delete(`/api/notifications/dlq/${seq}`);
      reload();
    },
    [reload],
  );

  return {
    items,
    loading,
    loadingMore,
    error,
    forbidden,
    hasMore,
    reload,
    loadMore,
    resend,
    dismiss,
  };
}
