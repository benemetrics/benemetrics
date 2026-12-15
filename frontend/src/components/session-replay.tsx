import { useEffect, useRef, useState } from "react";
import { MonitorPlay, X } from "lucide-react";
import "rrweb-player/dist/style.css";
import { useReplay, type RrwebEvent } from "@/hooks/use-replay";
import { Btn } from "@/components/ui-kit";

export function ReplayCard({ detail, onWatch }: { detail: string; onWatch: () => void }) {
  return (
    <section>
      <h3 className="mb-2 font-mono text-xs uppercase tracking-wider text-muted-foreground">
        Session replay
      </h3>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-code p-3">
        <div className="flex h-12 w-16 shrink-0 items-center justify-center rounded-sm border border-primary/40 bg-primary/10 text-primary">
          <MonitorPlay className="h-5 w-5" aria-hidden />
        </div>
        <div className="min-w-0 flex-1 font-mono text-xs">
          <div className="text-muted-foreground">{detail}</div>
        </div>
        <Btn variant="primary" onClick={onWatch}>
          <MonitorPlay className="h-4 w-4" />
          Watch replay
        </Btn>
      </div>
    </section>
  );
}

export function ReplaySheet({
  open,
  onClose,
  title,
  meta,
  appId,
  replayId,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  meta?: string | undefined;
  appId?: string | undefined;
  replayId?: string | null | undefined;
}) {
  const [navBottom, setNavBottom] = useState(0);
  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const header = document.querySelector("header");
      setNavBottom(header ? Math.ceil(header.getBoundingClientRect().bottom) : 0);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const realReplay = Boolean(appId && replayId);
  return (
    <div className="fixed inset-x-0 bottom-0 z-50 flex justify-end" style={{ top: navBottom }}>
      <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Session replay"
        className="relative flex h-full w-full max-w-2xl flex-col overflow-y-auto border-x border-b bg-background p-4 shadow-xl"
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-primary">
              <MonitorPlay className="h-3.5 w-3.5" aria-hidden /> Session replay
            </div>
            <p className="mt-1 break-words text-sm font-semibold">{title}</p>
            {meta && (
              <p className="mt-0.5 break-words font-mono text-[11px] text-muted-foreground">
                {meta}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label="Close replay"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {realReplay ? (
          <RealSessionReplay appId={appId!} replayId={replayId!} />
        ) : (
          <p className="py-16 text-center text-sm text-muted-foreground">
            No replay is available for this event.
          </p>
        )}
      </div>
    </div>
  );
}

type RunningPlayer = { $destroy: () => void; addEvent: (event: RrwebEvent) => void };

export function ReplayPlayer({ events }: { events: RrwebEvent[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const player = useRef<RunningPlayer>(undefined);
  const given = useRef(0);
  const latest = useRef(events);
  latest.current = events;
  const ready = events.length >= 2;

  const addNewEvents = () => {
    for (const event of latest.current.slice(given.current)) player.current?.addEvent(event);
    given.current = latest.current.length;
  };

  useEffect(() => {
    if (!ready || !ref.current) return;
    let disposed = false;
    void import("rrweb-player").then(({ default: Player }) => {
      if (disposed || !ref.current) return;
      const width = ref.current.clientWidth;
      const height = Math.max(160, Math.min(Math.round((width * 9) / 16), window.innerHeight - 260));
      const initial = latest.current.slice();
      player.current = new Player({
        target: ref.current,
        props: { events: initial as never, width, height, autoPlay: false, showController: true, speed: 1 },
      }) as unknown as RunningPlayer;
      given.current = initial.length;
      addNewEvents();
    });
    return () => {
      disposed = true;
      player.current?.$destroy();
      player.current = undefined;
      given.current = 0;
    };
  }, [ready]);

  useEffect(addNewEvents, [events]);
  return <div ref={ref} className="w-full max-w-full overflow-hidden" />;
}

function RealSessionReplay({ appId, replayId }: { appId: string; replayId: string }) {
  const { events, state } = useReplay(appId, replayId, true);
  if (state === "loading") {
    return (
      <div className="flex h-40 items-center justify-center rounded-md border bg-card font-mono text-xs text-muted-foreground">
        Loading replay…
      </div>
    );
  }
  if (state === "missing") {
    return (
      <div className="flex h-40 flex-col items-center justify-center gap-1 rounded-md border bg-card text-center font-mono text-xs text-muted-foreground">
        <span>No rrweb data for this replay.</span>
        <span className="text-[11px]">The session may have expired.</span>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div className="flex h-40 items-center justify-center rounded-md border bg-card font-mono text-xs text-muted-foreground">
        Replay unavailable.
      </div>
    );
  }
  return events ? <ReplayPlayer events={events} /> : null;
}
