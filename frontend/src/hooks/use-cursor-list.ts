import { useCallback, useEffect, useRef, useState } from "react";

// A cursor-paginated list: the first page loads with `load` and loadMore
// appends the next one. A change of `deps` or a reload starts again from the
// first page, and aborts any page still loading for the old one.
export function useCursorList<T>(
  load: (page: { limit: string; cursor?: string }, signal: AbortSignal) => Promise<T[]>,
  deps: readonly unknown[],
  cursorOf: (row: T) => string,
  pageSize: number,
) {
  const [rows, setRows] = useState<T[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const signal = useRef(new AbortController().signal);
  // The last fetched row's cursor, not the last row on screen: a row dropped
  // locally (an edit that leaves the filter) must not move the position.
  const cursor = useRef<string | undefined>(undefined);
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  const loadPage = (signal: AbortSignal, cursor?: string) =>
    load({ limit: String(pageSize), ...(cursor && { cursor }) }, signal);

  useEffect(() => {
    const controller = new AbortController();
    signal.current = controller.signal;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    loadPage(controller.signal)
      .then((page) => {
        setRows(page);
        cursor.current = page.length ? cursorOf(page[page.length - 1]!) : undefined;
        setHasMore(page.length === pageSize);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Request failed.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, pageSize, reloadKey]);

  const loadMore = async () => {
    if (!cursor.current) return;
    const current = signal.current;
    setLoadingMore(true);
    try {
      const page = await loadPage(current, cursor.current);
      setRows((loaded) => [...loaded, ...page]);
      if (page.length) cursor.current = cursorOf(page[page.length - 1]!);
      setHasMore(page.length === pageSize);
    } catch (cause) {
      if (!current.aborted) setError(cause instanceof Error ? cause.message : "Request failed.");
    } finally {
      if (!current.aborted) setLoadingMore(false);
    }
  };

  return { rows, setRows, hasMore, loading, loadingMore, error, reload, loadMore };
}
