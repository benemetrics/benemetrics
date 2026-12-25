import { useOutletContext } from "react-router-dom";
import type { AppOutlet } from "@/hooks/use-apps";
import { appOtlpUrl, ingestOrigin } from "@/lib/api";
import { Link, useParams } from "@/components/app-link";

export default function MetricsSetupPage() {
  const params = useParams();
  const { app } = useOutletContext<AppOutlet>();
  return (
    <div className="min-w-0">
      <title>{`${app.name} · Metrics setup — benemetrics`}</title>
      <p className="mb-4 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        Metrics are pushed to this app. Logs need a mapping:{" "}
        <Link
          to="/projects/$projectId/apps/$appId/log-setup"
          params={params}
          className="text-primary hover:underline"
        >
          Log setup
        </Link>
        .
      </p>
      <section className="pb-6" aria-labelledby="push-heading">
        <h2 id="push-heading" className="flex items-center gap-3 font-semibold">
          <span className="font-mono text-xs text-muted-foreground">01</span> Push metrics
        </h2>
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          Send the Prometheus text format to this app. A request takes up to 1000 series; labels
          become tags.
        </p>
        <pre
          aria-label="Push example"
          className="mt-3 overflow-x-auto rounded-md border bg-code p-3 font-mono text-[11px]"
        >{`curl -X POST --data-binary @metrics.txt \\
  "${ingestOrigin()}/api/1/metrics?sentry_key=${app.publicKey}"`}</pre>
      </section>
      <section className="border-t py-5" aria-labelledby="otlp-heading">
        <h2 id="otlp-heading" className="flex items-center gap-3 font-semibold">
          <span className="font-mono text-xs text-muted-foreground">02</span> OpenTelemetry metrics
        </h2>
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          Point an OTLP/JSON exporter at this URL (<code>OTEL_EXPORTER_OTLP_PROTOCOL=http/json</code>
          ) with cumulative temporality. A histogram is stored as its sum and count.
        </p>
        <code
          aria-label="OTLP metrics URL"
          className="mt-3 block break-all rounded-md border bg-code p-3 font-mono text-[11px]"
        >
          {appOtlpUrl(app, "metrics")}
        </code>
      </section>
    </div>
  );
}
