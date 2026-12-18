import { Copy, Save } from "lucide-react";
import { useState } from "react";
import { useOutletContext } from "react-router-dom";
import { toast } from "sonner";
import type { AiConfig } from "shared/apps";
import { copyToClipboard } from "@/lib/clipboard";
import { call, client } from "@/lib/client";
import { exporterEnv, scoreCurl } from "@/lib/llm";
import type { AppOutlet } from "@/hooks/use-apps";
import { Btn } from "@/components/ui-kit";
import { useParams } from "@/components/app-link";

const input = "min-w-0 rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs";

const protocols = ["http/protobuf", "http/json", "grpc"] as const;

const modes = [
  ["off", "Off", "Store tokens, cost and timing only. No prompt or response text."],
  ["redacted", "Redacted", "Store content after the patterns below are replaced with [redacted]."],
  ["full", "Full", "Store prompts and responses as sent."],
] as const;

export default function LlmSetupPage() {
  const params = useParams();
  const { app, updateApp, canWrite } = useOutletContext<AppOutlet>();
  const saved: AiConfig = app.aiConfig ?? { contentMode: "off", redactions: [], prices: [] };
  const [protocol, setProtocol] = useState<(typeof protocols)[number]>("http/protobuf");
  const [mode, setMode] = useState(saved.contentMode);
  const [redactions, setRedactions] = useState(saved.redactions.join("\n"));
  const [prices, setPrices] = useState(
    saved.prices.map((price) => ({
      model: price.model,
      input: String(price.inputPerMTok),
      output: String(price.outputPerMTok),
    })),
  );
  const [saving, setSaving] = useState(false);
  const env = exporterEnv(protocol, window.location.origin, app.publicKey);

  const save = async () => {
    setSaving(true);
    try {
      updateApp(
        await call(
          client.api.apps({ appId: params.appId! })["ai-config"].put({
            contentMode: mode,
            redactions: redactions.split("\n").filter((line) => line.trim() !== ""),
            prices: prices
              .filter((price) => price.model.trim() !== "")
              .map((price) => ({
                model: price.model.trim(),
                inputPerMTok: Number(price.input),
                outputPerMTok: Number(price.output),
              })),
          }),
        ),
      );
      toast.success("LLM setup saved");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save the LLM setup");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-w-0 space-y-8">
      <title>{`${app.name} · LLM setup — benemetrics`}</title>

      <section className="space-y-3">
        <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Connect an exporter</h2>
        <p className="text-sm text-muted-foreground">
          Send OpenTelemetry GenAI spans (<code>gen_ai.*</code>) from any instrumented app. Errors reach this app
          through the Sentry SDK with this app's DSN.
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

      <section className="space-y-3">
        <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Send scores</h2>
        <p className="text-sm text-muted-foreground">
          Attach a score to a model call from your app: a thumbs up or down, a number, or a category. Source is{" "}
          <code>user</code>, <code>code</code> or <code>judge</code>. The latest score of a name and source replaces
          the one before.
        </p>
        <div className="flex items-start gap-2">
          <pre className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-code p-3 font-mono text-xs">
            {scoreCurl(window.location.origin, app.publicKey)}
          </pre>
          <Btn onClick={() => copyToClipboard(scoreCurl(window.location.origin, app.publicKey), "Score request")}>
            <Copy className="h-3.5 w-3.5" /> Copy
          </Btn>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Prompt content</h2>
        <div className="space-y-2">
          {modes.map(([value, label, hint]) => (
            <label key={value} className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="content-mode"
                className="mt-1"
                checked={mode === value}
                disabled={!canWrite}
                onChange={() => setMode(value)}
              />
              <span>
                <span className="font-medium">{label}</span>
                <span className="block text-xs text-muted-foreground">{hint}</span>
              </span>
            </label>
          ))}
        </div>
        {mode === "redacted" && (
          <label className="block space-y-1 text-sm">
            <span className="text-xs text-muted-foreground">Patterns to redact, one regular expression per line</span>
            <textarea
              className={`${input} h-24 w-full`}
              value={redactions}
              disabled={!canWrite}
              onChange={(event) => setRedactions(event.target.value)}
            />
          </label>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
          Prices (USD per million tokens)
        </h2>
        <p className="text-sm text-muted-foreground">
          A call is priced by the longest model name listed here that its model starts with. Calls to an unlisted
          model have no cost.
        </p>
        <div className="space-y-2">
          {prices.map((price, index) => (
            <div key={index} className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Model"
                placeholder="model"
                className={`${input} w-56`}
                value={price.model}
                disabled={!canWrite}
                onChange={(event) =>
                  setPrices(prices.map((p, i) => (i === index ? { ...p, model: event.target.value } : p)))
                }
              />
              <input
                aria-label="Input price"
                placeholder="input"
                inputMode="decimal"
                className={`${input} w-24`}
                value={price.input}
                disabled={!canWrite}
                onChange={(event) =>
                  setPrices(prices.map((p, i) => (i === index ? { ...p, input: event.target.value } : p)))
                }
              />
              <input
                aria-label="Output price"
                placeholder="output"
                inputMode="decimal"
                className={`${input} w-24`}
                value={price.output}
                disabled={!canWrite}
                onChange={(event) =>
                  setPrices(prices.map((p, i) => (i === index ? { ...p, output: event.target.value } : p)))
                }
              />
              {canWrite && (
                <Btn onClick={() => setPrices(prices.filter((_, i) => i !== index))}>Remove</Btn>
              )}
            </div>
          ))}
          {canWrite && (
            <Btn onClick={() => setPrices([...prices, { model: "", input: "", output: "" }])}>Add a model</Btn>
          )}
        </div>
      </section>

      {canWrite && (
        <Btn variant="primary" onClick={save} disabled={saving}>
          <Save className="h-3.5 w-3.5" /> {saving ? "Saving…" : "Save"}
        </Btn>
      )}
    </div>
  );
}
