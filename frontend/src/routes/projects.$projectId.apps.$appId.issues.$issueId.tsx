import { useState } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";
import type { AppOutlet } from "@/hooks/use-apps";
import { toast } from "sonner";
import { Link, useParams } from "@/components/app-link";
import { NotFoundPage } from "@/components/not-found";
import { IssueDetail } from "@/components/issue-detail";
import { call, client } from "@/lib/client";
import { framesFromEventPayload, occurrencesToEvents, toIssueView } from "@/lib/issue-view";
import { mainPayload, toEventView } from "@/lib/event-view";
import { useEvent } from "@/hooks/use-events";
import type { IssueStatus } from "@/lib/data";
import { useIssueDetail, useIssueHistogram } from "@/hooks/use-issues";

export default function IssuePage() {
  const params = useParams();
  const { app, canWrite } = useOutletContext<AppOutlet>();
  const {
    issue,
    occurrences,
    event,
    notFound: issueNotFound,
    error: issueError,
    loading: issueLoading,
  } = useIssueDetail(params.appId, params.issueId);
  const [search] = useSearchParams();
  const eventId = search.get("event") ?? undefined;
  const asked = useEvent(params.appId, eventId);
  const histogram = useIssueHistogram(params.appId, params.issueId);
  const [override, setOverride] = useState<IssueStatus | undefined>(undefined);

  if (issueNotFound) return <NotFoundPage />;
  if (issueError) {
    return (
      <div role="alert" className="panel p-4 text-sm text-destructive">
        {issueError}
      </div>
    );
  }
  if (issueLoading || !issue || (eventId && asked.loading)) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading issue…</div>;
  }
  if (issue.appId !== params.appId) return <NotFoundPage />;

  const view = toIssueView(issue, override);
  const frames = framesFromEventPayload(event);
  const askedPayload = asked.data && mainPayload(asked.data.envelopeItems);
  const shown = framesFromEventPayload(askedPayload ?? null) ?? frames;
  if (shown) view.frames = shown;
  const traceId = ((askedPayload ?? event)?.["contexts"] as { trace?: { trace_id?: unknown } } | undefined)?.trace
    ?.trace_id;
  const occurred = occurrencesToEvents(view.id, occurrences);
  const picked = asked.data && { ...toEventView(asked.data), issueId: view.id };
  const events = picked
    ? [picked, ...occurred.filter((entry) => entry.id !== picked.id)]
    : occurred;

  const updateStatus = async (status: IssueStatus) => {
    setOverride(status);
    try {
      await call(client.api.apps({ appId: params.appId }).issues({ id: view.id }).patch({ status }));
    } catch (cause) {
      setOverride(undefined);
      toast.error(cause instanceof Error ? cause.message : "Could not update the issue");
    }
  };

  return (
    <div className="space-y-3">
      <title>{`${issue.title} — benemetrics`}</title>
      <div className="flex items-center justify-between font-mono text-xs text-muted-foreground">
        <Link
          to="/projects/$projectId/apps/$appId"
          params={{ projectId: params.projectId, appId: params.appId }}
          className="inline-flex items-center gap-1 hover:text-foreground"
        >
          ← Back to issues
        </Link>
        {app.platform === "ai" && typeof traceId === "string" && (
          <Link
            to="/projects/$projectId/apps/$appId/traces/$traceId"
            params={{ projectId: params.projectId, appId: params.appId, traceId }}
            className="underline hover:text-foreground"
          >
            View LLM trace
          </Link>
        )}
      </div>
      <div className="panel min-w-0 w-full p-5">
        <IssueDetail
          appId={params.appId}
          platform={app.platform}
          repo={app}
          histogram={histogram}
          events={events}
          selectedEventId={picked?.id}
          issue={view}
          status={view.status}
          onStatus={(status) => void updateStatus(status)}
          canWrite={canWrite}
        />
      </div>
    </div>
  );
}
