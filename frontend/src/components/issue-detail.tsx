import { useEffect, useState } from "react";
import { Check, EyeOff, ExternalLink, RotateCcw, X } from "lucide-react";
import { compact, type EventItem, type Issue, type IssueStatus } from "@/lib/data";
import { timeAgoReal } from "@/lib/time";
import { Btn, LevelBadge, Pill, ReplayBadge, Skeleton, Sparkline, formatReplayDuration } from "@/components/ui-kit";
import { ReplayCard, ReplaySheet } from "@/components/session-replay";
import { StackTrace } from "@/components/stack-trace";
import { AiSuggestion } from "@/components/ai-suggestion";
import { buildHref, useParams } from "@/components/app-link";
import { linearNewIssueUrl } from "@/lib/linear-link";
import { jiraNewIssueUrl } from "@/lib/jira-link";
import { BREAKDOWNS } from "@/lib/tracker-breakdowns";
import { useIssueTagBreakdown, useIssueTicket, useTracker } from "@/hooks/use-issues";
import { useProjectTrackerLink } from "@/hooks/use-projects";
import { useCurrentUser } from "@/lib/oidc";
import type { Platform } from "shared/origin";
import { cn } from "@/lib/utils";

export function IssueDetail({
  appId,
  platform,
  repo,
  histogram,
  events,
  selectedEventId,
  issue,
  status,
  onStatus,
  canWrite,
  onClose,
}: {
  appId: string | undefined;
  platform: Platform | undefined;
  repo?: { repoUrl: string | null; repoBranch: string | null };
  histogram: number[] | null;
  events: EventItem[];
  selectedEventId?: string | undefined;
  issue: Issue;
  status: IssueStatus;
  onStatus: (s: IssueStatus) => void;
  canWrite: boolean;
  onClose?: () => void;
}) {
  const [replayEvent, setReplayEvent] = useState<EventItem | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(selectedEventId ?? null);
  useEffect(() => {
    setSelectedId(selectedEventId ?? null);
  }, [issue.id, selectedEventId]);
  const selected = events.find((e) => e.id === selectedId) ?? events[0];
  const { projectId } = useParams();
  const user = useCurrentUser();
  const { tracker, loading: trackerLoading } = useTracker();
  const { ticket, failed: ticketFailed, loading: ticketLoading } = useIssueTicket(appId, issue.id, !!tracker);
  const { link, loading: linkLoading } = useProjectTrackerLink(projectId, !!tracker);
  const breakdowns = platform && tracker ? BREAKDOWNS[platform] : [];
  const firstRows = useIssueTagBreakdown(appId, issue.id, breakdowns[0]?.key);
  const secondRows = useIssueTagBreakdown(appId, issue.id, breakdowns[1]?.key);
  const tagBreakdowns = breakdowns.flatMap(({ title, column }, index) => {
    const rows = [firstRows, secondRows][index];
    return rows ? [{ title, column, rows }] : [];
  });
  const linkClass =
    "inline-flex items-center gap-1.5 rounded-md border border-border bg-secondary px-3 py-1.5 text-sm font-medium text-secondary-foreground transition-colors hover:bg-muted";
  const issueUrl =
    window.location.origin +
    buildHref("/projects/$projectId/apps/$appId/issues/$issueId", {
      projectId,
      appId,
      issueId: issue.id,
    });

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

      <div className="flex flex-wrap gap-2">
        {canWrite &&
          (status === "unresolved" ? (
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
          ))}
        {trackerLoading || ticketLoading || linkLoading ? (
          <Skeleton className="h-8 w-36" />
        ) : (
          tracker &&
          (ticket || tracker.type === "linear" || link) && (
            <a
              href={
                ticket
                  ? ticket.url
                  : tracker.type === "jira"
                    ? jiraNewIssueUrl(
                        issue,
                        issueUrl,
                        { siteUrl: tracker.siteUrl, projectId: link!.externalId, issueTypeId: link!.issueTypeId },
                        tagBreakdowns,
                      )
                    : linearNewIssueUrl(issue, issueUrl, tagBreakdowns, link?.externalKey)
              }
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              <ExternalLink className="h-4 w-4" />
              {ticket ? ticket.identifier : tracker.type === "jira" ? "Create in Jira" : "Create in Linear"}
            </a>
          )
        )}
        {tracker?.type === "jira" && !ticket && !link && !linkLoading && !trackerLoading && !ticketLoading && (
          <span className="self-center text-xs text-muted-foreground">
            {canWrite ? "Link a Jira project on the project page" : "No Jira project is linked to this project"}
          </span>
        )}
        {tracker && ticketFailed && !ticket && (
          <span className="self-center text-xs text-muted-foreground">
            Couldn't check {tracker.type === "jira" ? "Jira" : "Linear"} for an existing ticket
          </span>
        )}
      </div>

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

      {histogram ? (
        <Sparkline data={histogram} label="Events in the last 24 hours" className="h-12 w-full" />
      ) : (
        <Skeleton className="h-12 w-full" />
      )}

      <StackTrace key={issue.id} type={issue.type} message={issue.message} frames={issue.frames} />
      {appId && <AiSuggestion appId={appId} issueId={issue.id} canWrite={canWrite} isAdmin={user.isAdmin} repo={repo} />}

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
        <ReplayCard
          detail={`${selected.user} · ${formatReplayDuration(selected.replayDuration)}`}
          onWatch={() => setReplayEvent(selected)}
        />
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
        appId={appId}
        replayId={replayEvent?.replayId ?? null}
        meta={
          replayEvent
            ? `${replayEvent.user} · ${replayEvent.browser} · ${replayEvent.environment}`
            : undefined
        }
      />
    </div>
  );
}
