import { useCallback } from "react";
import { abortable, call, client } from "@/lib/client";
import { useResource } from "./use-resource";

const PAGE_SIZE = 50;

async function deadEventsPage(cursor: number | undefined, signal?: AbortSignal) {
  const events = await call(
    client.api["dead-events"].get({
      query: { limit: String(PAGE_SIZE), ...(cursor && { cursor: String(cursor) }) },
      ...abortable(signal),
    }),
  );
  return { events, more: events.length === PAGE_SIZE };
}

/** The dead-lettered events, newest first, one page at a time: `loadMore` appends the next. */
export function useDeadEvents() {
  const resource = useResource((signal) => deadEventsPage(undefined, signal), [], {
    fallbackError: "Failed to load the dead-lettered events.",
  });
  const { data, mutate, reload } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.events.at(-1)?.seq;
    if (!cursor) return;
    const next = await deadEventsPage(cursor);
    mutate((current) =>
      current.events.at(-1)?.seq === cursor
        ? { events: [...current.events, ...next.events], more: next.more }
        : current,
    );
  }, [data, mutate]);
  const resend = useCallback(
    async (seq: number) => {
      await call(client.api["dead-events"]({ seq }).resend.post());
      reload();
    },
    [reload],
  );
  const dismiss = useCallback(
    async (seq: number) => {
      await call(client.api["dead-events"]({ seq }).delete());
      reload();
    },
    [reload],
  );
  return { ...resource, loadMore, resend, dismiss };
}
