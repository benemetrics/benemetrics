import { useEffect, useState } from "react";
import { call, client } from "@/lib/client";

export type RrwebEvent = Record<string, unknown>;

export type ReplayState = "idle" | "loading" | "ready" | "missing" | "error";

/**
 * Loads the session segment by segment, in order: `events` grows as each one
 * arrives, and the replay is ready from the first. A segment that fails
 * after that ends the load and keeps what has arrived. The plain
 * `fetch(seg.url)` carries no auth header on purpose: it would break the
 * presigned object-store signature.
 */
export function useReplay(appId: string | undefined, replayId: string | null, open: boolean) {
  const [events, setEvents] = useState<RrwebEvent[] | null>(null);
  const [state, setState] = useState<ReplayState>("idle");

  useEffect(() => {
    if (!open || !appId || !replayId) return;
    let alive = true;
    setState("loading");
    setEvents(null);

    void (async () => {
      let received = 0;
      try {
        let cursor: string | undefined;
        for (let page = 0; page < 200; page += 1) {
          const result = await call(
            client.api.apps({ appId }).replays({ replayId: encodeURIComponent(replayId) }).get({
              query: { limit: 50, ...(cursor && { cursor }) },
            }),
          );
          if (!alive) return;
          if (!result.available) {
            setState("missing");
            return;
          }
          for (const { url } of result.segments) {
            const response = await fetch(url);
            if (!response.ok) {
              throw new Error(`segment fetch failed (${response.status})`);
            }
            const payload: unknown = await response.json();
            if (!alive) return;
            if (Array.isArray(payload) && payload.length > 0) {
              received += payload.length;
              setEvents((current) => [...(current ?? []), ...(payload as RrwebEvent[])]);
              setState("ready");
            }
          }
          if (!result.hasMore || !result.nextCursor) break;
          cursor = result.nextCursor;
        }
        if (alive && received === 0) setState("missing");
      } catch {
        if (alive && received === 0) setState("error");
      }
    })();

    return () => {
      alive = false;
    };
  }, [appId, replayId, open]);

  return { events, state };
}
