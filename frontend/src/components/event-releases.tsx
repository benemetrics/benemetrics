import { Archive, Radio } from "lucide-react";
import { useOutletContext } from "react-router-dom";
import type { ReactNode } from "react";
import { compact, crashFree } from "@/lib/data";
import { hoursSinceReal, timeAgoReal } from "@/lib/time";
import { Pill, Stat } from "@/components/ui-kit";
import { Link, useParams } from "@/components/app-link";
import { NotFoundPage } from "@/components/not-found";
import { useReleases, useReleaseTotals, type ReleaseSummary } from "@/hooks/use-releases";
import type { AppOutlet } from "@/hooks/use-apps";

export function EventReleases({
  stat,
  details,
}: {
  stat?: ReactNode;
  details?: (version: string) => ReactNode;
}) {
  const params = useParams();
  const { data: releases, notFound, error, loading, nextCursor, loadMore, loadingMore, moreError } = useReleases(params.appId);
  const totals = useReleaseTotals(params.appId);
  const { app, crashFree: sessions } = useOutletContext<AppOutlet>();
  if (notFound) return <NotFoundPage />;
  if (error) {
    return (
      <div role="alert" className="panel p-4 text-sm text-destructive">
        {error}
      </div>
    );
  }
  if (loading || !releases) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading releases…</div>;
  }

  const totalEvents = totals.data?.eventCount;
  const active = releases.filter((release) => hoursSinceReal(release.lastSeen) <= 72);
  const dead = releases.filter((release) => hoursSinceReal(release.lastSeen) > 72);

  return (
    <div className="min-w-0 space-y-6">
      <title>{`${app.name} · Releases — benemetrics`}</title>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat
          label="Active"
          value={<span className="text-success">{totals.data?.active ?? "—"}</span>}
          hint="seen in the last 3 days"
        />
        <Stat
          label="Dead"
          value={<span className="text-muted-foreground">{totals.data?.dead ?? "—"}</span>}
          hint="quiet for 3+ days"
        />
        <Stat
          label="Latest"
          value={<span className="font-mono text-lg">{releases[0]?.version ?? "—"}</span>}
          hint="newest release"
        />
        {stat ?? (
          <Stat
            label="Crash-free"
            value={sessions ? crashFree(sessions.sessionCount, sessions.crashedSessionCount) : "—"}
            hint="sessions without a crash, active releases"
          />
        )}
      </div>

      {totals.error && <p role="alert" className="text-sm text-destructive">Could not load release totals. <button type="button" className="underline" onClick={totals.reload}>Retry</button></p>}
      <section className="min-w-0 space-y-3">
        <SectionHead
          tone="active"
          title="Active releases"
          note="loaded releases still reporting events or sessions"
          count={active.length}
        />
        {active.length === 0 ? (
          <p className="panel p-6 text-center font-mono text-sm text-muted-foreground">
            {nextCursor ? "No active releases loaded yet." : "No release has reported in the last 3 days."}
          </p>
        ) : (
          <div className="min-w-0 space-y-3">
            {active.map((release) => (
              <ActiveRow
                key={release.version}
                release={release}
                share={totalEvents === undefined ? undefined : release.eventCount / (totalEvents || 1)}
                params={params}
                replays={app.platform !== "ai"}
                details={details?.(release.version)}
              />
            ))}
          </div>
        )}
      </section>

      <section className="min-w-0 space-y-3">
        <SectionHead
          tone="dead"
          title="Dead releases"
          note="loaded releases quiet for 3+ days"
          count={dead.length}
        />
        {dead.length === 0 ? (
          <p className="panel p-6 text-center font-mono text-sm text-muted-foreground">
            {nextCursor ? "No dead releases loaded yet." : "Every release is still reporting."}
          </p>
        ) : (
          <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {dead.map((release) => (
              <DeadCard key={release.version} release={release} params={params} replays={app.platform !== "ai"} details={details?.(release.version)} />
            ))}
          </div>
        )}
      </section>
      {moreError && <p role="alert" className="text-sm text-destructive">{moreError}</p>}
      {nextCursor && <button type="button" className="btn" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading…" : "Load more releases"}</button>}
    </div>
  );
}

function SectionHead({
  tone,
  title,
  note,
  count,
}: {
  tone: "active" | "dead";
  title: string;
  note: string;
  count: number;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {tone === "active" ? (
        <Radio className="h-4 w-4 text-success" aria-hidden />
      ) : (
        <Archive className="h-4 w-4 text-muted-foreground" aria-hidden />
      )}
      <h2 className="text-sm font-semibold">{title}</h2>
      <span className="rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
        {count}
      </span>
      <span className="w-full font-mono text-[11px] text-muted-foreground sm:w-auto sm:min-w-0 sm:flex-1">{note}</span>
    </div>
  );
}

function ActiveRow({
  release,
  share,
  params,
  replays,
  details,
}: {
  release: ReleaseSummary;
  share: number | undefined;
  params: { projectId: string; appId: string };
  replays: boolean;
  details: ReactNode;
}) {
  return (
    <article className="panel panel-hover min-w-0 p-4">
      <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-center">
      <div className="min-w-0 lg:w-48 lg:shrink-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-2 w-2 shrink-0 rounded-full bg-success" />
          <span className="truncate font-mono text-base font-semibold">{release.version}</span>
        </div>
        <div className="mt-1 font-mono text-[11px] text-muted-foreground">
          last seen {timeAgoReal(release.lastSeen)}
        </div>
        <div className="mt-2 flex min-w-0 flex-wrap gap-1">
          {release.environments.map((environment) => (
            <Pill key={environment}>{environment}</Pill>
          ))}
          {release.fatalCount > 0 && <Pill tone="destructive">{release.fatalCount} fatal</Pill>}
          {release.unresolvedIssueCount > 0 && (
            <Pill tone="warning">{release.unresolvedIssueCount} unresolved</Pill>
          )}
        </div>
      </div>

      <div className="min-w-0 flex-1">
        <Trend data={release.trend} />
        <div className="mt-1.5 flex min-w-0 items-center gap-2">
          <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary/70"
              style={{ width: `${Math.max(2, (share ?? 0) * 100)}%` }}
            />
          </div>
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            {share === undefined ? "—" : `${Math.round(share * 100)}%`} of events
          </span>
        </div>
      </div>

      <div className="grid min-w-0 grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:w-72 lg:shrink-0">
        <Metric label="events" value={compact(release.eventCount)} />
        <Metric label="issues" value={release.issueCount} />
        <Metric label="new issues" value={release.newIssueCount} />
        <Metric label="regressed" value={release.regressedIssueCount} />
        <Metric label="affected users" value={compact(release.userCount)} />
        {replays && <Metric label="replays" value={release.replayCount} />}
        {release.sessionCount > 0 && (
          <Metric
            label="crash-free"
            value={crashFree(release.sessionCount, release.crashedSessionCount)}
          />
        )}
      </div>

      <Link
        to="/projects/$projectId/apps/$appId"
        params={params}
        search={{ q: `release:"${release.version}"`, status: "all" }}
        className="shrink-0 rounded-md border border-primary/30 bg-accent px-3 py-1.5 text-center font-mono text-xs text-accent-foreground hover:bg-accent/70"
      >
        view issues
      </Link>
      </div>
      {details && <div className="mt-3 border-t pt-3">{details}</div>}
    </article>
  );
}

function DeadCard({
  release,
  params,
  replays,
  details,
}: {
  release: ReleaseSummary;
  params: { projectId: string; appId: string };
  replays: boolean;
  details: ReactNode;
}) {
  return (
    <article className="panel flex min-w-0 flex-col gap-2 p-3">
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-sm font-semibold text-muted-foreground">
          {release.version}
        </span>
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          {compact(release.eventCount)} events
        </span>
      </div>
      <div className="min-w-0 font-mono text-[11px] text-muted-foreground">
        quiet for {Math.round(hoursSinceReal(release.lastSeen) / 24)}d ·{" "}
        {release.issueCount} issues{replays && ` · ${release.replayCount} replays`}
        {release.sessionCount > 0 &&
          ` · ${crashFree(release.sessionCount, release.crashedSessionCount)} crash-free`}
        <div>
          {release.newIssueCount} new issues · {release.regressedIssueCount} regressed issues
        </div>
      </div>
      {details}
      <div className="flex min-w-0 items-center gap-1.5">
        {release.fatalCount > 0 && <Pill tone="destructive">{release.fatalCount} fatal</Pill>}
        <Link
          to="/projects/$projectId/apps/$appId"
          params={params}
          search={{ q: `release:"${release.version}"`, status: "all" }}
          className="ml-auto shrink-0 rounded-sm border border-border px-2 py-1 font-mono text-[11px] text-muted-foreground hover:border-primary/40 hover:text-foreground"
        >
          view issues
        </Link>
      </div>
    </article>
  );
}

function Metric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="font-mono text-sm">{value}</div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
    </div>
  );
}

function Trend({ data }: { data: number[] }) {
  const max = Math.max(...data, 1);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 100},${27 - (v / max) * 25}`);
  const line = pts.join(" ");
  return (
    <svg viewBox="0 0 100 28" preserveAspectRatio="none" className="h-14 w-full" aria-hidden>
      <polygon points={`0,28 ${line} 100,28`} className="fill-primary/10" />
      <polyline
        points={line}
        fill="none"
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
        className="stroke-primary"
      />
    </svg>
  );
}
