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
  const saved: AiConfig = app.aiConfig ?? { contentMode: "off", redactions: [] };
  const [mode, setMode] = useState(saved.contentMode);
  const [redactions, setRedactions] = useState(saved.redactions.join("\n"));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      onSaved(
        await call(
          client.api.apps({ appId: app.id })["ai-config"].put({
            contentMode: mode,
            redactions: redactions.split("\n").filter((line) => line.trim() !== ""),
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
    <div className="space-y-3 border-t pt-6">
      <section className="space-y-3">
        <h3 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Prompt content</h3>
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

      {canWrite && (
        <Btn variant="primary" onClick={save} disabled={saving}>
          <Save className="h-3.5 w-3.5" /> {saving ? "Saving…" : "Save LLM settings"}
        </Btn>
      )}
    </div>
  );
}
