import { useEffect, useState } from "react";
import { Check, EyeOff, MonitorPlay, RotateCcw, X } from "lucide-react";
import { compact, type EventItem, type Issue, type IssueStatus } from "@/lib/data";
import { timeAgoReal } from "@/lib/time";
import { Btn, LevelBadge, Pill, ReplayBadge, formatReplayDuration } from "@/components/ui-kit";
import { ReplaySheet } from "@/components/session-replay";
import { cn } from "@/lib/utils";

export function IssueDetail({
  events,
  issue,
  status,
  onStatus,
  canWrite,
  onClose,
}: {
  events: EventItem[];
  issue: Issue;
  status: IssueStatus;
  onStatus: (s: IssueStatus) => void;
  canWrite: boolean;
  onClose?: () => void;
}) {
  const [appOnly, setAppOnly] = useState(true);
  const [replayEvent, setReplayEvent] = useState<EventItem | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    setAppOnly(true);
    setSelectedId(null);
  }, [issue.id]);
  const selected = events.find((e) => e.id === selectedId) ?? events[0];
  const frames = appOnly ? issue.frames.filter((f) => f.inApp) : issue.frames;

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <LevelBadge level={issue.level} />
            <span className="font-mono text-xs text-primary">{issue.shortId}</span>
            <Pill
              tone={
                status === "resolved" ? "primary" : status === "ignored" ? "muted" : "destructive"
              }
            >
              {status}
            </Pill>
          </div>
          <h2 className="mt-2 text-lg font-bold">{issue.type}</h2>
          <p className="break-words text-sm text-muted-foreground">{issue.message}</p>
          <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
            {issue.culprit}
          </p>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {canWrite && (
        <div className="flex flex-wrap gap-2">
          {status === "unresolved" ? (
            <>
              <Btn variant="primary" onClick={() => onStatus("resolved")}>
                <Check className="h-4 w-4" />
                Resolve
              </Btn>
              <Btn onClick={() => onStatus("ignored")}>
                <EyeOff className="h-4 w-4" />
                Ignore
              </Btn>
            </>
          ) : (
            <Btn onClick={() => onStatus("unresolved")}>
              <RotateCcw className="h-4 w-4" />
              Reopen
            </Btn>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
        {[
          ["events", compact(issue.events)],
          ["users", compact(issue.users)],
          ["first", timeAgoReal(issue.firstSeen)],
          ["last", timeAgoReal(issue.lastSeen)],
        ].map(([k, v]) => (
          <div key={k} className="rounded-md bg-muted px-2 py-1.5">
            <div className="text-[10px] uppercase text-muted-foreground">{k}</div>
            <div className="text-sm font-semibold">{v}</div>
          </div>
        ))}
      </div>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
            Stack trace
          </h3>
          <div className="flex gap-1 rounded-md bg-muted p-0.5 text-xs">
            {(
              [
                ["App only", true],
                ["Full", false],
              ] as const
            ).map(([l, v]) => (
              <button
                key={l}
                onClick={() => setAppOnly(v)}
                className={cn(
                  "rounded-sm px-2 py-0.5",
                  appOnly === v ? "bg-card shadow-sm" : "text-muted-foreground",
                )}
              >
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-hidden rounded-lg border bg-code font-mono text-xs">
          <div className="break-words border-b px-3 py-2 text-destructive">
            {issue.type}: {issue.message}
          </div>
          {frames.length === 0 && (
            <div className="px-3 py-2 text-muted-foreground">No stack trace available.</div>
          )}
          {frames.map((f, idx) => (
            <div key={idx} className="border-b last:border-0">
              <div
                className={cn(
                  "flex flex-wrap gap-x-2 break-all px-3 py-2",
                  !f.inApp && "opacity-50",
                )}
              >
                <span className="text-muted-foreground">at</span>
                <span className="font-semibold text-warning">{f.fn}</span>
                <span className="text-muted-foreground">
                  ({f.file}:<span className="text-foreground">{f.line}</span>:{f.col})
                </span>
              </div>
              {f.context && (
                <pre className="overflow-x-auto bg-card py-1">
                  {f.context.map((c) => (
                    <div
                      key={c.line}
                      className={cn(
                        "px-3",
                        c.line === f.line && "bg-destructive/10 text-foreground",
                      )}
                    >
                      <span className="mr-4 inline-block w-8 text-right text-muted-foreground">
                        {c.line}
                      </span>
                      {c.code}
                    </div>
                  ))}
                </pre>
              )}
            </div>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap gap-1">
        {selected && (
          <span className="mr-1 self-center font-mono text-[11px] text-primary">
            event {selected.id.slice(0, 10)}
          </span>
        )}
        {Object.entries(
          selected
            ? {
                environment: selected.environment,
                release: selected.release,
                browser: selected.browser,
                os: selected.os,
                user: selected.user,
                seen: timeAgoReal(selected.timestamp),
              }
            : issue.tags,
        ).map(([k, v]) => (
          <Pill key={k}>
            {k}: <span className="text-foreground">{v}</span>
          </Pill>
        ))}
      </div>

      {selected?.hasReplay && (
        <section>
          <h3 className="mb-2 font-mono text-xs uppercase tracking-wider text-muted-foreground">
            Session replay
          </h3>
          <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-code p-3">
            <div className="flex h-12 w-16 shrink-0 items-center justify-center rounded-sm border border-primary/40 bg-primary/10 text-primary">
              <MonitorPlay className="h-5 w-5" aria-hidden />
            </div>
            <div className="min-w-0 flex-1 font-mono text-xs">
              <div className="font-semibold">rrweb recording</div>
              <div className="text-muted-foreground">
                {selected.user} · {formatReplayDuration(selected.replayDuration)}
              </div>
            </div>
            <Btn variant="primary" onClick={() => setReplayEvent(selected)}>
              <MonitorPlay className="h-4 w-4" />
              Watch replay
            </Btn>
          </div>
        </section>
      )}

      <section>
        <h3 className="mb-2 font-mono text-xs uppercase tracking-wider text-muted-foreground">
          Recent events
        </h3>
        <div className="divide-y rounded-lg border">
          {events.length === 0 && (
            <div className="p-3 text-xs text-muted-foreground">No recent events.</div>
          )}
          {events.map((e) => (
            <div
              key={e.id}
              role="button"
              tabIndex={0}
              aria-pressed={selected?.id === e.id}
              onClick={() => setSelectedId(e.id)}
              onKeyDown={(k) => (k.key === "Enter" || k.key === " ") && setSelectedId(e.id)}
              className={cn(
                "grid cursor-pointer grid-cols-[6rem_minmax(0,1fr)_5.5rem_4.5rem] items-center gap-2 px-3 py-2 font-mono text-[11px] hover:bg-muted/40",
                selected?.id === e.id && "bg-primary/10",
              )}
            >
              <span className="truncate text-primary">{e.id.slice(0, 10)}</span>
              <span className="truncate text-muted-foreground">
                {e.user} · {e.os}
              </span>
              <span className="flex justify-end">
                {e.hasReplay && (
                  <ReplayBadge duration={e.replayDuration} onClick={() => setReplayEvent(e)} />
                )}
              </span>
              <span className="text-right text-muted-foreground">{timeAgoReal(e.timestamp)}</span>
            </div>
          ))}
        </div>
      </section>

      <ReplaySheet
        open={!!replayEvent}
        onClose={() => setReplayEvent(null)}
        title={replayEvent?.title ?? ""}
        meta={
          replayEvent
            ? `${replayEvent.user} · ${replayEvent.browser} · ${replayEvent.environment}`
            : undefined
        }
      />
    </div>
  );
}
