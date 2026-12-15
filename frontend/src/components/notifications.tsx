import { useState } from "react";
import { BellRing, Bell, CheckCircle2, RotateCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { timeAgoReal } from "@/lib/time";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Btn } from "@/components/ui-kit";
import { Link } from "@/components/app-link";
import { useDeadEvents } from "@/hooks/use-dead-events";
import { useDeadLetters } from "@/hooks/use-notifications";

export function NotificationBell() {
  const {
    items,
    loading,
    loadingMore,
    error,
    forbidden,
    hasMore,
    reload,
    loadMore,
    resend,
    dismiss,
  } = useDeadLetters();
  const dead = useDeadEvents();
  const [busy, setBusy] = useState<number | null>(null);

  const act = async (seq: number, resendDelivery: boolean) => {
    setBusy(seq);
    try {
      if (resendDelivery) {
        await resend(seq);
        toast.success("Notification resent");
      } else {
        await dismiss(seq);
        toast.success("Notification deleted");
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not update notification");
    } finally {
      setBusy(null);
    }
  };

  const deadEvents = dead.data?.events.length ?? 0;
  const count = items.length + deadEvents;
  const more = hasMore || dead.data?.more;

  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) return;
        reload();
        dead.reload();
      }}
    >
      <PopoverTrigger asChild>
        <button
          aria-label={`Notifications, ${count} undelivered`}
          className="relative flex h-7 w-7 items-center justify-center rounded-md hover:bg-muted"
        >
          <Bell className="h-4 w-4" />
          {count > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[9px] font-semibold text-destructive-foreground ring-2 ring-background">
              {count}
              {more ? "+" : ""}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-[min(92vw,380px)] overflow-hidden p-0 shadow-[var(--glow)]"
      >
        <div className="flex items-center gap-2.5 border-b bg-muted/50 px-3 py-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-destructive/10 text-destructive">
            <BellRing className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">Undelivered alerts</p>
            <p className="text-xs text-muted-foreground">Fired, but failed after retries.</p>
          </div>
          {count > 0 && (
            <span className="rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 font-mono text-[10px] text-destructive">
              {count}
              {more ? "+" : ""}
            </span>
          )}
        </div>
        {forbidden ? (
          <div className="px-3 py-8 text-center">
            <p className="text-sm font-medium">Admin access required</p>
            <p className="mt-1 text-xs text-muted-foreground">
              The dead-letter queue is restricted to administrators.
            </p>
          </div>
        ) : loading ? (
          <div className="px-3 py-8 text-center text-sm text-muted-foreground">
            Loading notifications…
          </div>
        ) : error ? (
          <div role="alert" className="space-y-2 px-3 py-6 text-center text-sm text-destructive">
            <p>{error}</p>
            <Btn onClick={reload}>Retry</Btn>
          </div>
        ) : count === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
            <CheckCircle2 className="h-6 w-6 text-success" />
            <p className="text-sm font-medium">All caught up</p>
            <p className="text-xs text-muted-foreground">Every alert was delivered.</p>
          </div>
        ) : (
          <ul className="max-h-96 divide-y overflow-auto">
            {items.map((delivery) => {
              const title = delivery.notification?.title ?? "Unknown notification";
              const rule = delivery.notification?.ruleName;
              const channel = delivery.channel?.name ?? "unknown channel";
              return (
                <li
                  key={delivery.seq}
                  className="relative space-y-1.5 py-3 pl-4 pr-3 transition-colors before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:rounded-full before:bg-destructive hover:bg-muted/40"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 text-sm font-medium">{title}</p>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {timeAgoReal(delivery.failedAt)}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {rule ? `${rule} · ` : ""}
                    <span className="text-foreground/70">→ {channel}</span>
                  </p>
                  <p className="break-words rounded-sm bg-destructive/5 px-1.5 py-1 font-mono text-[11px] text-destructive">
                    {delivery.attempts} attempts · {delivery.error}
                  </p>
                  <div className="flex gap-1.5 pt-0.5">
                    <button
                      onClick={() => void act(delivery.seq, true)}
                      disabled={busy === delivery.seq}
                      className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                    >
                      <RotateCw className="h-3 w-3" />
                      Resend
                    </button>
                    <button
                      onClick={() => void act(delivery.seq, false)}
                      disabled={busy === delivery.seq}
                      className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
            {deadEvents > 0 && (
              <li className="p-3 text-center text-xs">
                <Link to="/notifications" className="text-primary hover:underline">
                  {deadEvents}
                  {dead.data?.more ? "+" : ""} dead-lettered events
                </Link>
              </li>
            )}
            {hasMore && (
              <li className="p-2 text-center">
                <Btn onClick={() => void loadMore()} disabled={loadingMore}>
                  {loadingMore ? "Loading…" : "Load more"}
                </Btn>
              </li>
            )}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
