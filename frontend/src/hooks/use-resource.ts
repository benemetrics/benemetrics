import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";

export class NotFoundError extends Error {}

export interface Resource<T> {
  data: T | null;
  error: string | null;
  notFound: boolean;
  loading: boolean;
  reload: () => void;
  mutate: (update: (data: T) => T) => void;
}

interface ResourceOptions {
  enabled?: boolean;
  fallbackError?: string;
  initialData?: null;
}

export function useResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
  options: ResourceOptions = {},
): Resource<T> {
  const { enabled = true, fallbackError = "Request failed." } = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(!enabled);
  const [loading, setLoading] = useState(enabled);
  const [reloadKey, setReloadKey] = useState(0);

  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  const mutate = useCallback(
    (update: (data: T) => T) => setData((data) => data && update(data)),
    [],
  );

  useEffect(() => {
    if (!enabled) {
      setNotFound(true);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);
    setNotFound(false);

    void (async () => {
      try {
        const value = await loadRef.current(controller.signal);
        if (!alive) return;
        setData(value);
      } catch (cause) {
        if (!alive || controller.signal.aborted) return;
        if (cause instanceof NotFoundError || (cause instanceof ApiError && cause.status === 404)) {
          setNotFound(true);
        } else {
          setError(cause instanceof Error ? cause.message : fallbackError);
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled, reloadKey]);

  return { data, error, notFound, loading, reload, mutate };
}
