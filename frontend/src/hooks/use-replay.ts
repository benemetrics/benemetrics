import { useEffect, useState } from "react";
import { call, client } from "@/lib/client";

export type RrwebEvent = Record<string, unknown>;

export type ReplayState = "idle" | "loading" | "ready" | "missing" | "error";

/**
 * Loads the full session: walks `nextCursor`, then each presigned URL.
 * The plain `fetch(seg.url)` carries no auth header on purpose — it would
 * break the presigned object-store signature.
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
      try {
        const urls: string[] = [];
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
          urls.push(...result.segments.map(({ url }) => url));
          if (!result.hasMore || !result.nextCursor) break;
          cursor = result.nextCursor;
        }

        const rrweb: RrwebEvent[] = [];
        for (const url of urls) {
          const response = await fetch(url);
          if (!response.ok) {
            throw new Error(`segment fetch failed (${response.status})`);
          }
          const payload: unknown = await response.json();
          if (Array.isArray(payload)) rrweb.push(...(payload as RrwebEvent[]));
        }
        if (!alive) return;
        setEvents(rrweb);
        setState(rrweb.length > 0 ? "ready" : "missing");
      } catch {
        if (alive) setState("error");
      }
    })();

    return () => {
      alive = false;
    };
  }, [appId, replayId, open]);

  return { events, state };
}
