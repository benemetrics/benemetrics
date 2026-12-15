import { Link, useParams } from "@/components/app-link";
import { NotFoundPage } from "@/components/not-found";
import { useKnown } from "@/hooks/use-known";
import { useResource } from "@/hooks/use-resource";
import { abortable, call, client } from "@/lib/client";
import { eventLevel, mainPayload, type StoredEventRecord } from "@/lib/event-view";

function titleOf(payload: Record<string, unknown>): string {
  const exception = payload["exception"] as
    { values?: Array<{ type?: string; value?: string }> } | undefined;
  const first = exception?.values?.[0];
  if (first?.type && first.value) return `${first.type}: ${first.value}`;
  if (first?.value) return first.value;
  if (typeof payload["message"] === "string") return payload["message"];
  const transaction = payload["transaction"];
  if (typeof transaction === "string") return transaction;
  return "Event";
}

export default function EventDetailPage() {
  const params = useParams();
  const known = useKnown<StoredEventRecord>(params["eventId"]);
  const { data: loaded, notFound, error, loading } = useResource<Record<string, unknown>>(
    async (signal) =>
      mainPayload(
        (
          await call(
            client.api
              .apps({ appId: params.appId! })
              .events({ eventId: encodeURIComponent(params["eventId"]!) })
              .get(abortable(signal)),
          )
        ).envelopeItems,
      ),
    [params.appId, params["eventId"]],
    { enabled: !!params.appId && !!params["eventId"], fallbackError: "Failed to load the event." },
  );

  const data = loaded ?? (known && mainPayload(known.envelopeItems));
  if (notFound) return <NotFoundPage />;
  if (loading && !data) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading event…</div>;
  }
  if (error) {
    return (
      <div role="alert" className="panel p-4 text-sm text-destructive">
        {error}
      </div>
    );
  }
  if (!data) return <NotFoundPage />;

  return (
    <div className="min-w-0 space-y-3">
      <title>{`${titleOf(data)} — benemetrics`}</title>
      <Link
        to="/projects/$projectId/apps/$appId/events"
        params={{ projectId: params.projectId, appId: params.appId }}
        className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground"
      >
        ← Back to events
      </Link>
      <div className="panel min-w-0 space-y-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
            {eventLevel(data, data["type"] === "transaction" || "start_timestamp" in data)}
          </span>
          <span className="break-all font-mono text-xs text-muted-foreground">
            {params["eventId"]}
          </span>
        </div>
        <h1 className="break-words text-xl font-bold">{titleOf(data)}</h1>
        <pre className="max-h-[70vh] overflow-auto rounded-lg border bg-code p-4 font-mono text-[11px]">
          {JSON.stringify(data, null, 2)}
        </pre>
      </div>
    </div>
  );
}
