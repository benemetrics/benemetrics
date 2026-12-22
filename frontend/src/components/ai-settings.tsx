import { useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { validAiSettings, type AiSettings } from "shared/ai";
import { Btn, Skeleton } from "@/components/ui-kit";
import { useAiModel } from "@/hooks/use-ai";
import { useResource } from "@/hooks/use-resource";
import { abortable, call, client } from "@/lib/client";

export function AppAiSettings({ appId, canWrite, children }: { appId: string; canWrite: boolean; children?: ReactNode }) {
  const model = useAiModel();
  return (
    <section className="panel max-w-xl space-y-6 p-4 sm:p-5">
      <h2 className="font-semibold">AI</h2>
      <div className="space-y-3">
        <h3 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Suggestions</h3>
        {model.data?.model === null && (
          <p className="text-sm text-muted-foreground">
            AI is not configured. An admin can connect a model in Settings → Integrations.
          </p>
        )}
        <Settings appId={appId} canWrite={canWrite} />
      </div>
      {children}
    </section>
  );
}

function Settings({ appId, canWrite }: { appId: string; canWrite: boolean }) {
  const settings = useResource(
    (signal) => call(client.api.apps({ appId })["ai-settings"].get(abortable(signal))),
    [appId],
  );
  if (settings.error || settings.notFound) {
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">Could not load AI settings.</p>
        <Btn onClick={settings.reload}>Retry AI settings</Btn>
      </div>
    );
  }
  if (settings.loading || !settings.data) return <Skeleton className="h-24 w-full" />;
  return <SettingsForm appId={appId} settings={settings.data} canWrite={canWrite} />;
}

function SettingsForm({ appId, settings, canWrite }: { appId: string; settings: AiSettings; canWrite: boolean }) {
  const [limit, setLimit] = useState(String(settings.dailyLimit ?? ""));
  const [rate, setRate] = useState(String(settings.autoMinRate ?? ""));
  const [sendSource, setSendSource] = useState(settings.sendSource);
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
    try {
      const updated = await call(client.api.apps({ appId })["ai-settings"].put(body));
      setLimit(String(updated.dailyLimit ?? ""));
      setRate(String(updated.autoMinRate ?? ""));
      setSendSource(updated.sendSource);
      toast.success("AI settings saved");
    } catch {
      toast.error("Could not save AI settings");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <fieldset disabled={!canWrite || saving} className="space-y-3">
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
      </fieldset>
      {canWrite && <Btn variant="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Btn>}
    </form>
  );
}
