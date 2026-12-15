import { useState } from "react";
import { BellRing, RotateCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Btn, Crumbs } from "@/components/ui-kit";
import { DeadEvents } from "@/components/dead-events";
import { useDeadLetters } from "@/hooks/use-notifications";
import { cn } from "@/lib/utils";
import { timeAgoReal } from "@/lib/time";

function Deliveries() {
  const {
    items,
    loading,
    error,
    forbidden,
    hasMore,
    loadMore,
    loadingMore,
    reload,
    resend,
    dismiss,
  } = useDeadLetters();

  const act = async (seq: number, retry: boolean) => {
    try {
      if (retry) {
        await resend(seq);
        toast.success("Notification resent");
      } else {
        await dismiss(seq);
        toast.success("Notification dismissed");
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not update notification");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <Btn onClick={reload} disabled={loading}>
          <BellRing className="h-4 w-4" />
          Refresh
        </Btn>
      </div>

      {forbidden && <p className="text-sm text-destructive">Admin access required.</p>}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {loading && (
        <p className="panel p-6 text-center text-sm text-muted-foreground">
          Loading notifications…
        </p>
      )}
      {!loading && !forbidden && !error && items.length === 0 && (
        <p className="panel p-8 text-center font-mono text-sm text-muted-foreground">
          No dead-lettered notifications.
        </p>
      )}

      <section className="space-y-3">
        {items.map((delivery) => {
          const title = delivery.notification?.title ?? "Unknown notification";
          const channel = delivery.channel?.name ?? "unknown channel";
          return (
            <article key={delivery.seq} className="panel border-l-2 border-destructive p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-destructive">
                      {delivery.channel?.type ?? "unknown"}
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {timeAgoReal(delivery.failedAt)}
                    </span>
                  </div>
                  <h2 className="break-words text-sm font-bold">{title}</h2>
                  <p className="mt-1 break-words text-sm text-muted-foreground">
                    {delivery.notification?.message}
                  </p>
                  {delivery.preview && (
                    <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-sm bg-muted p-2 font-mono text-xs">
                      {delivery.preview}
                    </pre>
                  )}
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
                    <span>channel: {channel}</span>
                    <span>attempts: {delivery.attempts}</span>
                    <span className="text-destructive">{delivery.error}</span>
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  {delivery.notification && (
                    <Btn onClick={() => void act(delivery.seq, true)}>
                      <RotateCw className="h-3.5 w-3.5" />
                      Resend
                    </Btn>
                  )}
                  <Btn variant="danger" onClick={() => void act(delivery.seq, false)}>
                    <Trash2 className="h-3.5 w-3.5" />
                    Dismiss
                  </Btn>
                </div>
              </div>
            </article>
          );
        })}
      </section>

      {hasMore && (
        <div className="flex justify-center">
          <Btn onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Load more"}
          </Btn>
        </div>
      )}
    </div>
  );
}

const groups = [
  { id: "deliveries", label: "Deliveries", about: "Dead-lettered deliveries — notifications that could not be delivered after retries and now wait in JetStream." },
  { id: "events", label: "Events", about: "Dead-lettered events — ingested events whose issues and alerts could not be processed after retries." },
] as const;

export default function NotificationsPage() {
  const [group, setGroup] = useState<(typeof groups)[number]["id"]>("deliveries");
  return (
    <div className="space-y-6">
      <title>Notifications — benemetrics</title>
      <div>
        <Crumbs items={[{ label: "settings" }, { label: "notifications" }]} />
        <h1 className="mt-3 text-3xl font-bold tracking-tight">Notifications</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {groups.find(({ id }) => id === group)!.about}
        </p>
      </div>
      <nav className="flex gap-1 border-b font-mono text-sm">
        {groups.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setGroup(id)}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 hover:text-foreground",
              group === id ? "border-primary text-foreground" : "border-transparent text-muted-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </nav>
      {group === "deliveries" ? <Deliveries /> : <DeadEvents />}
    </div>
  );
}
