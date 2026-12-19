import { useCallback } from "react";
import { abortable, call, client, type Data } from "@/lib/client";
import { useResource } from "./use-resource";

export type ChannelRecord = Data<ReturnType<typeof client.api.projects>["channels"]["get"]>[number];

const PAGE_SIZE = 50;

async function channelsPage(projectId: string, cursor: string, signal?: AbortSignal) {
  const channels = await call(
    client.api.projects({ projectId }).channels.get({
      query: { limit: String(PAGE_SIZE), ...(cursor && { cursor }) },
      ...abortable(signal),
    }),
  );
  return { channels, more: channels.length === PAGE_SIZE };
}

/** A project's alert channels, newest first, one page at a time. */
export function useProjectChannels(projectId: string | undefined) {
  const resource = useResource((signal) => channelsPage(projectId!, "", signal), [projectId], {
    enabled: !!projectId,
    fallbackError: "Failed to load channels.",
  });
  const { data, mutate } = resource;
  const loadMore = useCallback(async () => {
    const cursor = data?.more && data.channels.at(-1)?.id;
    if (!cursor || !projectId) return;
    const next = await channelsPage(projectId, cursor);
    // Appended only to the page it continues.
    mutate((current) =>
      current.channels.at(-1)?.id === cursor
        ? { channels: [...current.channels, ...next.channels], more: next.more }
        : current,
    );
  }, [data, mutate, projectId]);
  return { ...resource, loadMore };
}
