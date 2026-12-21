import { Save } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { AiConfig } from "shared/apps";
import { call, client } from "@/lib/client";
import type { AppDetail } from "@/hooks/use-apps";
import { Btn } from "@/components/ui-kit";

const input = "min-w-0 rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs";

const modes = [
  ["off", "Off", "Store tokens, cost and timing only. No prompt or response text."],
  ["redacted", "Redacted", "Store content after the patterns below are replaced with [redacted]."],
  ["full", "Full", "Store prompts and responses as sent."],
] as const;

export function LlmSettings({
  app,
  canWrite,
  onSaved,
}: {
  app: AppDetail;
  canWrite: boolean;
  onSaved: (patch: Partial<AppDetail>) => void;
}) {
  const saved: AiConfig = app.aiConfig ?? { contentMode: "off", redactions: [], prices: [] };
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

  const save = async () => {
    setSaving(true);
    try {
      onSaved(
        await call(
          client.api.apps({ appId: app.id })["ai-config"].put({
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
      toast.success("LLM settings saved");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save the LLM settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8">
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
          Calls are priced from the built-in prices of their provider and model (OpenAI, Anthropic, Gemini, Mistral,
          xAI, DeepSeek, Groq, Cohere, Perplexity), taken when the call arrives. List a model here to override its
          built-in price or to price one the list does not know: the longest name listed that the call's model starts
          with wins. Calls to an unpriced model have no cost.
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

      {canWrite && (
        <Btn variant="primary" onClick={save} disabled={saving}>
          <Save className="h-3.5 w-3.5" /> {saving ? "Saving…" : "Save LLM settings"}
        </Btn>
      )}
    </div>
  );
}
