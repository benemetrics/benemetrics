import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { validAiSettings, type AiSettings } from "shared/ai";
import { LlmSettings } from "@/components/llm-settings";
import { Btn, Skeleton } from "@/components/ui-kit";
import type { AppDetail } from "@/hooks/use-apps";
import { useAiModel } from "@/hooks/use-ai";
import { useResource } from "@/hooks/use-resource";
import { abortable, call, client } from "@/lib/client";

type AiApp = Pick<AppDetail, "id" | "platform" | "aiConfig">;

export function AppAiSettings({ app, canWrite, onSaved }: { app: AiApp; canWrite: boolean; onSaved: (patch: Partial<AppDetail>) => void }) {
  const settings = useResource(
    (signal) => call(client.api.apps({ appId: app.id })["ai-settings"].get(abortable(signal))),
    [app.id],
  );
  return (
    <section className="panel max-w-xl space-y-6 p-4 sm:p-5">
      <h2 className="font-semibold">AI</h2>
      {settings.error || settings.notFound ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">Could not load AI settings.</p>
          <Btn onClick={settings.reload}>Retry AI settings</Btn>
        </div>
      ) : settings.loading || !settings.data ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <SettingsForm app={app} settings={settings.data} canWrite={canWrite} onSaved={onSaved} />
      )}
    </section>
  );
}

function SettingsForm({ app, settings, canWrite, onSaved }: { app: AiApp; settings: AiSettings; canWrite: boolean; onSaved: (patch: Partial<AppDetail>) => void }) {
  const model = useAiModel();
  const [limit, setLimit] = useState(String(settings.dailyLimit ?? ""));
  const [rate, setRate] = useState(String(settings.autoMinRate ?? ""));
  const [sendSource, setSendSource] = useState(settings.sendSource);
  const saved = app.aiConfig ?? { contentMode: "off", redactions: [] };
  const [mode, setMode] = useState(saved.contentMode);
  const [redactions, setRedactions] = useState(saved.redactions.join("\n"));
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const body = {
      dailyLimit: limit === "" ? null : Number(limit),
      autoMinRate: rate === "" ? null : Number(rate),
      sendSource,
    };
    if (!validAiSettings(body)) {
      toast.error("Check the daily limit and the event rate (needs a limit).");
      return;
    }
    setSaving(true);
    const results = await Promise.allSettled([
      call(client.api.apps({ appId: app.id })["ai-settings"].put(body)),
      app.platform === "ai"
        ? call(
            client.api.apps({ appId: app.id })["ai-config"].put({
              contentMode: mode,
              redactions: redactions.split("\n").filter((line) => line.trim() !== ""),
            }),
          )
        : undefined,
    ]);
    const [updated, config] = results;
    if (updated.status === "fulfilled") {
      setLimit(String(updated.value.dailyLimit ?? ""));
      setRate(String(updated.value.autoMinRate ?? ""));
      setSendSource(updated.value.sendSource);
    }
    if (config.status === "fulfilled" && config.value) onSaved(config.value);
    const failed = results.find((result) => result.status === "rejected");
    if (failed) toast.error(failed.reason instanceof Error ? failed.reason.message : "Could not save AI settings");
    else toast.success("AI settings saved");
    setSaving(false);
  }

  return (
    <form onSubmit={save} className="space-y-6">
      <fieldset disabled={!canWrite || saving} className="space-y-3">
        <h3 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Suggestions</h3>
        {model.data?.model === null && (
          <p className="text-sm text-muted-foreground">
            AI is not configured. An admin can connect a model in Settings → Integrations.
          </p>
        )}
        <label className="block space-y-1 text-sm">
          <span>Suggestions per UTC day</span>
          <input type="number" min="1" value={limit} onChange={(event) => setLimit(event.target.value)} className="block w-full rounded-md border bg-background px-2.5 py-2" />
        </label>
        <label className="block space-y-1 text-sm">
          <span>Minimum events per minute</span>
          <input type="number" min="0" step="any" value={rate} onChange={(event) => setRate(event.target.value)} aria-describedby="ai-rate-help" className="block w-full rounded-md border bg-background px-2.5 py-2" />
        </label>
        <p id="ai-rate-help" className="text-xs text-muted-foreground">Leave the rate blank to turn off automatic suggestions.</p>
        <div className="flex items-start gap-2 text-sm">
          <input id="ai-send-source" type="checkbox" checked={sendSource} onChange={(event) => setSendSource(event.target.checked)} aria-describedby="ai-source-help" className="mt-1" />
          <div>
            <label htmlFor="ai-send-source">Send source code to the AI</label>
            <p id="ai-source-help" className="text-xs text-muted-foreground">
              Includes the code around the failing lines, from your uploaded source maps, in what is sent to the AI endpoint.
            </p>
          </div>
        </div>
        {app.platform === "ai" && (
          <LlmSettings mode={mode} onMode={setMode} redactions={redactions} onRedactions={setRedactions} />
        )}
      </fieldset>
      {canWrite && <Btn variant="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Btn>}
    </form>
  );
}
