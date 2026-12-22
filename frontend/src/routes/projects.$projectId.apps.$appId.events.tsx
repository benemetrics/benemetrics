import { useMemo, useState } from "react";
import { toast } from "sonner";
import type { Level } from "@/lib/data";
import { timeAgoReal } from "@/lib/time";
import { Btn, LevelBadge, ReplayBadge } from "@/components/ui-kit";
import { ReplaySheet } from "@/components/session-replay";
import { cn } from "@/lib/utils";
import { useOutletContext } from "react-router-dom";
import { Link, useParams } from "@/components/app-link";
import type { AppOutlet } from "@/hooks/use-apps";
import { NotFoundPage } from "@/components/not-found";
import { LlmCalls } from "@/components/llm-calls";
import { useAppEvents } from "@/hooks/use-events";
import { useLive } from "@/hooks/use-live";
import { eventPayloads, toEventView, type EventView, type StoredEventRecord } from "@/lib/event-view";

const LEVELS: Array<Level | "all"> = ["all", "fatal", "error", "warning", "info"];

interface OpenReplay {
  event: EventView;
}

export default function EventsPage() {
  const { app } = useOutletContext<AppOutlet>();
  return app.platform === "ai" ? (
    <div className="space-y-8">
      <LlmCalls />
      <section className="space-y-3">
        <div>
          <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Traces</h2>
          <p className="text-xs text-muted-foreground">
            One event per trace, with its spans, and the events SDKs send; the calls above are the model, tool and
            agent steps inside them.
          </p>
        </div>
        <AppEvents />
      </section>
    </div>
  ) : (
    <AppEvents />
  );
}

function AppEvents() {
  const params = useParams();
  const { app } = useOutletContext<AppOutlet>();
  const [level, setLevel] = useState<Level | "all">("all");
  const [time, setTime] = useState("all");
  const [sinceInput, setSinceInput] = useState("");
  const [untilInput, setUntilInput] = useState("");
  const [presetSince, setPresetSince] = useState<string>();
  const [replay, setReplay] = useState<OpenReplay | null>(null);

  const invalid =
    (time === "since" || time === "range") &&
    (!sinceInput ||
      (time === "range" && (!untilInput || Date.parse(sinceInput) > Date.parse(untilInput))));
  const since = invalid
    ? undefined
    : time === "all"
      ? undefined
      : time === "since" || time === "range"
        ? sinceInput
        : presetSince;
  const until = !invalid && time === "range" ? untilInput : undefined;
  const filter = {
    ...(since ? { since } : {}),
    ...(until ? { until } : {}),
    ...(level !== "all" ? { level } : {}),
  };

  const {
    events,
    notFound: eventsNotFound,
    loading,
    loadingMore,
    error,
    hasMore,
    loadMore,
    prepend,
  } = useAppEvents(params.appId, filter, !invalid);
  // A live event is newer than any closed range: it is added only when the
  // range is open-ended and the level matches.
  useLive<StoredEventRecord>(
    params.appId && `/api/apps/${params.appId}/events/live`,
    (record) => {
      if (until || eventPayloads(record.envelopeItems).replay) return;
      if (level === "all" || toEventView(record).level === level) prepend(record);
    },
  );

  const visible = useMemo(() => events.map(toEventView), [events]);

  if (eventsNotFound) return <NotFoundPage />;

  const openReplay = (event: EventView) => {
    if (!event.replayId) {
      toast.error("This event has no replay reference.");
      return;
    }
    setReplay({ event });
  };

  return (
    <div className="space-y-3">
      <title>{`${app.name} · Events — benemetrics`}</title>
      <div className="grid w-full max-w-md grid-cols-5 gap-1 rounded-md bg-muted p-1">
        {LEVELS.map((l) => (
          <Btn
            key={l}
            onClick={() => setLevel(l)}
            className={cn(
              "justify-center border-0 px-1.5 py-1 text-xs capitalize sm:px-3",
              level === l ? "bg-card text-foreground shadow-sm" : "text-muted-foreground",
            )}
          >
            {l}
          </Btn>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label>
          Time{" "}
          <select
            aria-label="Event time filter"
            value={time}
            className="rounded-md border bg-card px-2 py-2"
            onChange={(e) => {
              const hours = Number(e.target.value);
              if (hours) setPresetSince(new Date(Date.now() - hours * 3_600_000).toISOString());
              setTime(e.target.value);
            }}
          >
            <option value="all">All time</option>
            <option value="1">Last hour</option>
            <option value="24">Last 24 hours</option>
            <option value="168">Last 7 days</option>
            <option value="since">Since</option>
            <option value="range">Date range</option>
          </select>
        </label>
        {(time === "since" || time === "range") && (
          <label>
            Since (UTC)
            <input
              aria-label="Events since"
              type="datetime-local"
              value={sinceInput.replace("Z", "")}
              className="min-w-0 rounded-md border bg-card px-2 py-2"
              onChange={(e) => setSinceInput(e.target.value ? e.target.value + "Z" : "")}
            />
          </label>
        )}
        {time === "range" && (
          <label>
            Until (UTC)
            <input
              aria-label="Events until"
              type="datetime-local"
              value={untilInput.replace("Z", "")}
              className="min-w-0 rounded-md border bg-card px-2 py-2"
              onChange={(e) => setUntilInput(e.target.value ? e.target.value + "Z" : "")}
            />
          </label>
        )}
        <span className="ml-auto text-muted-foreground">
          {visible.length}
          {hasMore ? "+" : ""} events
        </span>
      </div>
      {invalid && (
        <p role="alert" className="text-xs text-destructive">
          Choose a valid start and end time.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="overflow-hidden rounded-lg border bg-code font-mono text-xs">
        {loading && <div className="p-6 text-center text-muted-foreground">Loading events…</div>}
        {!loading && visible.length === 0 && (
          <div className="p-6 text-center text-muted-foreground">No matching events.</div>
        )}
        {visible.map((event, index) => (
          <div
            key={`${event.id}:${events[index]?.receivedAt}`}
            className={cn(
              "flex flex-col gap-1 border-b px-3 py-2 last:border-0 hover:bg-muted/40 md:flex-row md:items-center md:gap-3",
              events[index]?.live && "live-row",
            )}
          >
            <Link
              to="/projects/$projectId/apps/$appId/events/$eventId"
              params={{ projectId: params.projectId, appId: params.appId, eventId: event.id }}
              state={events[index]}
              className="flex min-w-0 flex-1 flex-col gap-1 md:flex-row md:items-center md:gap-3"
            >
              <span className="w-20 shrink-0 text-muted-foreground">
                {timeAgoReal(event.timestamp)}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <LevelBadge level={event.level} />
              </span>
              <span className="min-w-0 flex-1 truncate text-foreground">{event.title}</span>
              <span className="min-w-0 truncate text-muted-foreground md:w-64 md:shrink-0">
                {event.environment} · {event.release} · {event.browser}
              </span>
            </Link>
            <span className="flex md:w-24 md:shrink-0 md:justify-end">
              {event.hasReplay && <ReplayBadge onClick={() => openReplay(event)} />}
            </span>
          </div>
        ))}
      </div>
      <div className="flex justify-center">
        {hasMore ? (
          <Btn onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Load more events"}
          </Btn>
        ) : (
          <p role="status" className="text-xs text-muted-foreground">
            {visible.length ? "End of results" : "No matching events · End of results"}
          </p>
        )}
      </div>
      <ReplaySheet
        open={!!replay}
        onClose={() => setReplay(null)}
        title={replay?.event.title ?? ""}
        appId={params.appId}
        replayId={replay?.event.replayId ?? null}
        meta={
          replay
            ? `${replay.event.user} · ${replay.event.browser} · ${replay.event.environment} · ${replay.event.release}`
            : undefined
        }
      />
    </div>
  );
}
