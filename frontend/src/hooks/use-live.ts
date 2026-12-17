import { useEffect, useRef, useState } from "react";
import { authorizedFetch } from "@/lib/api";

/**
 * Reads one of the app's live streams (`…/live`, JSON lines) for as long as
 * the page is open, calling `onLine` with each line. When the stream ends
 * (the server ends each after 5 minutes, a deploy, the network), it opens it
 * again from the last line read, so nothing is missed; a repeated line is
 * the page's to apply idempotently. Each stream's first line is only its
 * start time, to resume from. A 404 means access is gone, and it stops.
 */
export function useLive<T extends { receivedAt: string }>(
  path: string | undefined,
  onLine: (line: T) => void,
): boolean {
  const [connected, setConnected] = useState(false);
  const handler = useRef(onLine);
  handler.current = onLine;

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      // Empty at first: the server starts at its own now.
      let since = "";
      while (!signal.aborted) {
        try {
          const response = await authorizedFetch(`${path}${since}`, { signal });
          if (response.status === 404) return;
          if (response.ok && response.body) {
            setConnected(true);
            // A reader loop: Safari cannot iterate a ReadableStream.
            const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
            let pending = "";
            let start = true;
            for (let read = await reader.read(); !read.done; read = await reader.read()) {
              const lines = (pending + read.value).split("\n");
              pending = lines.pop()!;
              for (const line of lines.filter((line) => line.trim())) {
                const parsed = JSON.parse(line) as T;
                since = `?since=${encodeURIComponent(parsed.receivedAt)}`;
                if (!start) handler.current(parsed);
                start = false;
              }
            }
          }
        } catch {
          // A dropped connection: open it again below.
        }
        setConnected(false);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    })();
    return () => {
      controller.abort();
      setConnected(false);
    };
  }, [path]);

  return connected;
}
