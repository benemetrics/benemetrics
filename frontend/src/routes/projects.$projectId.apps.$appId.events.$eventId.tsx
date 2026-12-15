import { useState } from "react";
import { Navigate } from "react-router-dom";
import { buildHref, Link, useParams } from "@/components/app-link";
import { NotFoundPage } from "@/components/not-found";
import { ReplayCard, ReplaySheet } from "@/components/session-replay";
import { StackTrace } from "@/components/stack-trace";
import { LevelBadge, Pill } from "@/components/ui-kit";
import { useKnown } from "@/hooks/use-known";
import { useResource } from "@/hooks/use-resource";
import { abortable, call, client } from "@/lib/client";
import { useEvent } from "@/hooks/use-events";
import { mainPayload, toEventView, type StoredEventRecord } from "@/lib/event-view";
import { framesFromEventPayload } from "@/lib/issue-view";
import { timeAgoReal } from "@/lib/time";

export default function EventDetailPage() {
  const params = useParams();
  const [watching, setWatching] = useState(false);
  const known = useKnown<StoredEventRecord>(params["eventId"]);
  const { data: loaded, notFound, error, loading } = useEvent(params.appId, params["eventId"]);
  const issue = useResource<{ id: string }>(
    (signal) =>
      call(
        client.api
          .apps({ appId: params.appId! })
          .events({ eventId: encodeURIComponent(params["eventId"]!) })
          .issue.get(abortable(signal)),
      ),
    [params.appId, params["eventId"]],
    { enabled: !!params.appId && !!params["eventId"] },
  );

  const record = loaded ?? known;
  if (issue.data)
    return (
      <Navigate
        replace
        to={buildHref(
          "/projects/$projectId/apps/$appId/issues/$issueId",
          { ...params, issueId: issue.data.id },
          { event: params["eventId"] },
        )}
      />
    );
  if (issue.loading)
    return <div className="panel p-6 text-sm text-muted-foreground">Loading event…</div>;
  if (notFound) return <NotFoundPage />;
  if (loading && !record) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading event…</div>;
  }
  if (error) {
    return (
      <div role="alert" className="panel p-4 text-sm text-destructive">
        {error}
      </div>
    );
  }
  if (!record) return <NotFoundPage />;

  const view = toEventView(record);
  const payload = mainPayload(record.envelopeItems);
  const exception = (
    payload["exception"] as { values?: Array<{ type?: string; value?: string }> } | undefined
  )?.values?.[0];
  const frames = framesFromEventPayload(payload);

  return (
    <div className="min-w-0 space-y-3">
      <title>{`${view.title} — benemetrics`}</title>
      <Link
        to="/projects/$projectId/apps/$appId/events"
        params={{ projectId: params.projectId, appId: params.appId }}
        className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground"
      >
        ← Back to events
      </Link>
      <div className="panel min-w-0 space-y-4 p-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <LevelBadge level={view.level} />
            <span className="break-all font-mono text-xs text-primary">{view.id}</span>
          </div>
          {exception ? (
            <>
              <h2 className="mt-2 text-lg font-bold">{exception.type ?? "Error"}</h2>
              <p className="break-words text-sm text-muted-foreground">{exception.value}</p>
            </>
          ) : (
            <h2 className="mt-2 break-words text-lg font-bold">{view.title}</h2>
          )}
        </div>

        {exception && (
          <StackTrace
            type={exception.type ?? "Error"}
            message={exception.value ?? ""}
            frames={frames ?? []}
          />
        )}

        <div className="flex flex-wrap gap-1">
          {Object.entries({
            environment: view.environment,
            release: view.release,
            browser: view.browser,
            os: view.os,
            user: view.user,
            seen: timeAgoReal(view.timestamp),
          }).map(([k, v]) => (
            <Pill key={k}>
              {k}: <span className="text-foreground">{v}</span>
            </Pill>
          ))}
        </div>

        {view.replayId && (
          <ReplayCard detail={view.user} onWatch={() => setWatching(true)} />
        )}

        <details>
          <summary className="cursor-pointer font-mono text-xs uppercase tracking-wider text-muted-foreground">
            Raw event
          </summary>
          <pre className="mt-2 max-h-[70vh] overflow-auto rounded-lg border bg-code p-4 font-mono text-[11px]">
            {JSON.stringify(payload, null, 2)}
          </pre>
        </details>
      </div>
      <ReplaySheet
        open={watching}
        onClose={() => setWatching(false)}
        title={view.title}
        appId={params.appId}
        replayId={view.replayId ?? null}
        meta={`${view.user} · ${view.browser} · ${view.environment} · ${view.release}`}
      />
    </div>
  );
}
