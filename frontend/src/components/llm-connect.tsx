import { Copy } from "lucide-react";
import { useState } from "react";
import { ingestOrigin } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { exporterEnv, scoreCurl } from "@/lib/llm";
import { Btn } from "@/components/ui-kit";

const protocols = ["http/protobuf", "http/json", "grpc"] as const;

const title = "font-mono text-xs uppercase tracking-wider text-muted-foreground";

export function ExporterSnippet({ publicKey }: { publicKey: string }) {
  const [protocol, setProtocol] = useState<(typeof protocols)[number]>("http/protobuf");
  const env = exporterEnv(protocol, ingestOrigin(), publicKey);
  return (
    <section className="space-y-3 text-left">
      <h2 className={title}>Connect an exporter</h2>
      <p className="font-sans text-sm text-muted-foreground">
        Send OpenTelemetry GenAI spans (<code>gen_ai.*</code>) from any instrumented app. Errors reach this app through
        the Sentry SDK with this app's DSN.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {protocols.map((candidate) => (
          <button
            key={candidate}
            type="button"
            onClick={() => setProtocol(candidate)}
            className={`rounded-md border px-2.5 py-1 font-mono text-xs ${
              protocol === candidate ? "border-primary text-primary" : "text-muted-foreground"
            }`}
          >
            {candidate}
          </button>
        ))}
        <Btn onClick={() => copyToClipboard(env, "Exporter settings")}>
          <Copy className="h-3.5 w-3.5" /> Copy
        </Btn>
      </div>
      <pre className="overflow-x-auto rounded-md border bg-code p-3 font-mono text-xs">{env}</pre>
    </section>
  );
}

export function ScoreSnippet({ publicKey }: { publicKey: string }) {
  const curl = scoreCurl(ingestOrigin(), publicKey);
  return (
    <section className="space-y-3 text-left">
      <h2 className={title}>Send scores</h2>
      <p className="font-sans text-sm text-muted-foreground">
        Attach a score to a model call from your app: a thumbs up or down, a number, or a category. Source is{" "}
        <code>user</code>, <code>code</code> or <code>judge</code>. The latest score of a name and source replaces the
        one before. You can also review calls by hand.
      </p>
      <div className="flex items-start gap-2">
        <pre className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-code p-3 font-mono text-xs">{curl}</pre>
        <Btn onClick={() => copyToClipboard(curl, "Score request")}>
          <Copy className="h-3.5 w-3.5" /> Copy
        </Btn>
      </div>
    </section>
  );
}
