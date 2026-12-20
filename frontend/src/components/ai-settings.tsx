import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { validAiSettings, type AiSettings } from "shared/ai";
import { Btn, Skeleton } from "@/components/ui-kit";
import { useAiModel } from "@/hooks/use-ai";
import { useResource } from "@/hooks/use-resource";
import { abortable, call, client } from "@/lib/client";

export function AppAiSettings({ appId, canWrite }: { appId: string; canWrite: boolean }) {
  const model = useAiModel();
  return (
    <section className="panel max-w-xl space-y-5 p-4 sm:p-5">
      <header className="space-y-1">
        <h2 className="font-semibold">AI suggestions</h2>
        {model.data?.model === null && (
          <p className="text-sm text-muted-foreground">
            AI is not configured. An admin can connect a model in Settings → Integrations.
          </p>
        )}
      </header>
      <Settings appId={appId} canWrite={canWrite} />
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
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const body = { ...settings, dailyLimit: limit === "" ? null : Number(limit), autoMinRate: rate === "" ? null : Number(rate) };
    if (!validAiSettings(body)) {
      toast.error("Enter a positive daily limit before setting an event rate.");
      return;
    }
    setSaving(true);
    try {
      const updated = await call(client.api.apps({ appId })["ai-settings"].put(body));
      setLimit(String(updated.dailyLimit ?? ""));
      setRate(String(updated.autoMinRate ?? ""));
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
      </fieldset>
      {canWrite && <Btn variant="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Btn>}
    </form>
  );
}
