import { RotateCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Btn } from "@/components/ui-kit";
import { useDeadEvents } from "@/hooks/use-dead-events";
import { timeAgoReal } from "@/lib/time";

export function DeadEvents() {
  const {
    data, loading, error, reload,
    loadMore, resend, dismiss,
  } = useDeadEvents();

  const act = async (seq: number, retry: boolean) => {
    try {
      await (retry ? resend(seq) : dismiss(seq));
      toast.success(retry ? "Event resent" : "Event dismissed");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not update the event");
    }
  };

  if (loading && !data) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading dead-lettered events…</div>;
  }
  if (error) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{error}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {data?.events.length === 0 && (
        <p className="panel p-8 text-center font-mono text-sm text-muted-foreground">
          No dead-lettered events.
        </p>
      )}
      {data?.events.map((event) => (
        <article key={event.seq} className="panel border-l-2 border-destructive p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs">
                <span className="font-bold">{event.subject ?? "unknown subject"}</span>
                <span>attempts: {event.attempts}</span>
                <span className="text-muted-foreground">{timeAgoReal(event.failedAt)}</span>
                <span className="text-destructive">{event.error}</span>
              </div>
              {event.preview !== null && (
                <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-muted-foreground">
                  {event.preview}
                </pre>
              )}
            </div>
            <div className="flex shrink-0 gap-2">
              <Btn onClick={() => void act(event.seq, true)}>
                <RotateCw className="h-3.5 w-3.5" />
                Resend
              </Btn>
              <Btn variant="danger" onClick={() => void act(event.seq, false)}>
                <Trash2 className="h-3.5 w-3.5" />
                Dismiss
              </Btn>
            </div>
          </div>
        </article>
      ))}
      {data?.more && (
        <div className="flex justify-center">
          <Btn onClick={() => void loadMore().catch(() => toast.error("Failed to load more events."))}>
            Load more events
          </Btn>
        </div>
      )}
    </div>
  );
}
