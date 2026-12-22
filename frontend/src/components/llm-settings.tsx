import type { AiConfig } from "shared/apps";

export function LlmSettings({
  mode,
  onMode,
  redactions,
  onRedactions,
}: {
  mode: AiConfig["contentMode"];
  onMode: (mode: AiConfig["contentMode"]) => void;
  redactions: string;
  onRedactions: (redactions: string) => void;
}) {
  return (
    <section className="space-y-3 border-t pt-6">
      <h3 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Prompt content</h3>
      <div className="space-y-2">
        {(
          [
            ["off", "Off", "Store tokens, cost and timing only. No prompt or response text."],
            ["redacted", "Redacted", "Store content after the patterns below are replaced with [redacted]."],
            ["full", "Full", "Store prompts and responses as sent."],
          ] as const
        ).map(([value, label, hint]) => (
          <label key={value} className="flex items-start gap-2 text-sm">
            <input type="radio" name="content-mode" className="mt-1" checked={mode === value} onChange={() => onMode(value)} />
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
          <textarea className="h-24 w-full min-w-0 rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs" value={redactions} onChange={(event) => onRedactions(event.target.value)} />
        </label>
      )}
    </section>
  );
}
