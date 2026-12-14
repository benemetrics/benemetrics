import { useState } from "react";
import { Bell, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ChannelForm } from "@/components/create-forms";
import { ConfirmAction } from "@/components/confirm-action";
import { ChannelIcon } from "@/components/channel-icon";
import { Btn, Pill } from "@/components/ui-kit";
import type { ChannelType } from "@/lib/data";
import { channelTarget, channelTypes, channelVerified } from "@/lib/channels";
import { api } from "@/lib/api";
import { useProjectChannels, type ChannelRecord } from "@/hooks/use-channels";

function channelView(channel: ChannelRecord) {
  const type = (
    channelTypes.includes(channel.type as ChannelType) ? channel.type : "webhook"
  ) as ChannelType;
  return {
    ...channel,
    type,
    target: channelTarget(type, channel.config, channel.secretsConfigured),
    verified: channelVerified(type, channel.config, channel.secretsConfigured),
  };
}

export function ProjectChannels({ projectId, canWrite }: { projectId: string; canWrite: boolean }) {
  const { data, error: channelsError, loadMore, mutate } = useProjectChannels(projectId);
  const channels = data?.channels;
  const [adding, setAdding] = useState(false);
  const [editingChannel, setEditingChannel] = useState<ReturnType<typeof channelView> | null>(null);
  const [deletingChannel, setDeletingChannel] = useState<ChannelRecord | null>(null);

  return (
    <>
      <section>
        <h2 className="mb-3 flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-muted-foreground">
          <Bell className="h-3.5 w-3.5" /> Alert channels
          <Btn
            className="ml-auto font-sans normal-case tracking-normal"
            disabled={!canWrite}
            onClick={() => {
              setEditingChannel(null);
              setAdding(!adding);
            }}
          >
            <Plus className="h-4 w-4" />
            Add channel
          </Btn>
        </h2>
        {(adding || editingChannel) && (
          <div className="mb-3">
            <ChannelForm
              key={editingChannel?.id ?? "new"}
              initial={editingChannel ?? undefined}
              onCancel={() => {
                setAdding(false);
                setEditingChannel(null);
              }}
              // The answer is the saved channel: it replaces its row, or heads
              // the list (newest first), without reloading every page.
              submit={async (input) => {
                if (editingChannel) {
                  const saved = await api.patch<ChannelRecord>(
                    `/api/projects/${projectId}/channels/${editingChannel.id}`,
                    input,
                  );
                  mutate((current) => ({
                    ...current,
                    channels: current.channels.map((c) => (c.id === saved.id ? saved : c)),
                  }));
                } else {
                  const created = await api.post<ChannelRecord>(
                    `/api/projects/${projectId}/channels`,
                    input,
                  );
                  mutate((current) => ({ ...current, channels: [created, ...current.channels] }));
                }
              }}
              onDone={() => {
                const editing = editingChannel !== null;
                setAdding(false);
                setEditingChannel(null);
                toast.success(editing ? "Channel updated" : "Channel added");
              }}
            />
          </div>
        )}
        {channelsError && (
          <p role="alert" className="mb-2 text-xs text-destructive">
            {channelsError}
          </p>
        )}
        {channels?.length === 0 && (
          <div className="panel p-6 text-center text-sm text-muted-foreground">
            No channels yet.
          </div>
        )}
        <div className="panel divide-y">
          {channels?.map((raw) => {
            const c = channelView(raw);
            return (
              <div
                key={c.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-3"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <ChannelIcon type={c.type} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{c.name}</div>
                    <div className="truncate font-mono text-xs text-muted-foreground">
                      {c.target}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2 sm:flex-row sm:items-center">
                  {c.verified ? (
                    <Pill tone="primary">verified</Pill>
                  ) : (
                    <Pill tone="warning">incomplete</Pill>
                  )}
                  <Btn
                    title={`Send test to ${c.name}`}
                    aria-label={`Send test to ${c.name}`}
                    disabled={!canWrite}
                    onClick={async () => {
                      try {
                        const result = await api.post<{
                          result: { ok: boolean; error?: string };
                        }>(`/api/projects/${projectId}/channels/${c.id}/test`);
                        if (result.result.ok) toast.success(`${c.name} notified`);
                        else toast.error(result.result.error ?? `${c.name} test failed`);
                      } catch (cause) {
                        toast.error(
                          cause instanceof Error ? cause.message : "Test delivery failed",
                        );
                      }
                    }}
                  >
                    <Send className="h-3.5 w-3.5" />
                  </Btn>
                  <Btn
                    title={`Edit ${c.name}`}
                    aria-label={`Edit ${c.name}`}
                    disabled={!canWrite}
                    onClick={() => {
                      setAdding(false);
                      setEditingChannel(c);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Btn>
                  <Btn
                    title={`Delete ${c.name}`}
                    aria-label={`Delete ${c.name}`}
                    variant="danger"
                    disabled={!canWrite}
                    onClick={() => setDeletingChannel(raw)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Btn>
                </div>
              </div>
            );
          })}
        </div>
        {data?.more && (
          <div className="mt-3 flex justify-center">
            <Btn
              onClick={() =>
                void loadMore().catch(() => toast.error("Failed to load more channels."))
              }
            >
              Load more channels
            </Btn>
          </div>
        )}
      </section>

      <ConfirmAction
        open={!!deletingChannel}
        onClose={() => setDeletingChannel(null)}
        title={`Delete ${deletingChannel?.name ?? "channel"}?`}
        description="Rules that target this channel will stop using it. A channel that is a rule's only target must be retargeted first."
        label="Delete channel"
        danger
        onConfirm={async () => {
          if (!deletingChannel) return;
          try {
            await api.delete(`/api/projects/${projectId}/channels/${deletingChannel.id}`);
            if (editingChannel?.id === deletingChannel.id) setEditingChannel(null);
            mutate((current) => ({
              ...current,
              channels: current.channels.filter(({ id }) => id !== deletingChannel.id),
            }));
            setDeletingChannel(null);
            toast.success("Channel deleted");
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Could not delete channel");
          }
        }}
      />
    </>
  );
}
