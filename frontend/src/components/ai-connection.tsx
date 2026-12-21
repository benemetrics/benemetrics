import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Btn, Skeleton } from "@/components/ui-kit";
import { useResource } from "@/hooks/use-resource";
import { abortable, call, client, type Data } from "@/lib/client";

type Connection = Data<typeof client.api.settings.ai["get"]>;

const otherModel = "__other";

const inputClass = "block w-full rounded-md border bg-background px-2.5 py-2";

export function AiConnection() {
  const connection = useResource((signal) => call(client.api.settings.ai.get(abortable(signal))), []);
  return (
    <section className="panel max-w-xl space-y-4 p-4 sm:p-5">
      <header className="space-y-1">
        <h2 className="font-semibold">AI suggestions</h2>
        <p className="text-sm text-muted-foreground">
          Any OpenAI-compatible endpoint. Limits are set per app, in the app's AI tab.
        </p>
      </header>
      {connection.error || connection.notFound ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">Could not load the AI connection.</p>
          <Btn onClick={connection.reload}>Retry</Btn>
        </div>
      ) : connection.loading || !connection.data ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <ConnectionForm initial={connection.data} />
      )}
    </section>
  );
}

function ConnectionForm({ initial }: { initial: Connection }) {
  const [saved, setSaved] = useState(initial);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [model, setModel] = useState(initial.model);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const configured = saved.baseUrl !== "";
  const providers = useResource((signal) => call(client.api.settings.ai.providers.get(abortable(signal))), []);
  const provider = providers.data?.find((candidate) => candidate.baseUrl === baseUrl.trim());
  const models = useResource(
    (signal) => call(client.api.settings.ai.providers({ providerId: provider!.id }).models.get(abortable(signal))),
    [provider?.id],
    { enabled: provider !== undefined },
  );
  const listed = provider && !models.loading && !models.error && !models.notFound ? models.data : null;
  const picked = listed?.find((entry) => entry.id === model);
  const [other, setOther] = useState(false);
  const dropsKey = saved.keyConfigured && !apiKey && baseUrl.trim() !== saved.baseUrl;

  async function save(event: FormEvent, clearKey = false) {
    event.preventDefault();
    if (!baseUrl.trim() || !model.trim()) {
      toast.error("Enter a base URL and a model.");
      return;
    }
    setBusy(true);
    try {
      setSaved(await call(client.api.settings.ai.put({ baseUrl: baseUrl.trim(), model: model.trim(), ...(clearKey ? { apiKey: "" } : apiKey && { apiKey }) })));
      setApiKey("");
      toast.success("AI connection saved");
    } catch {
      toast.error("Could not save the AI connection");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await call(client.api.settings.ai.delete());
      setSaved({ baseUrl: "", model: "", keyConfigured: false });
      setBaseUrl("");
      setModel("");
      setApiKey("");
      toast.success("AI connection removed");
    } catch {
      toast.error("Could not remove the AI connection");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <fieldset disabled={busy} className="space-y-3">
        {providers.data && (
          <label className="block space-y-1 text-sm">
            <span>AI provider</span>
            <select value={provider?.baseUrl ?? ""} onChange={(event) => (setBaseUrl(event.target.value), setModel(""), setOther(false))} className={inputClass}>
              <option value="">Custom</option>
              {providers.data.map((candidate) => (
                <option key={candidate.baseUrl} value={candidate.baseUrl}>{candidate.name}</option>
              ))}
            </select>
          </label>
        )}
        {!provider && !providers.loading && (
          <label className="block space-y-1 text-sm">
            <span>AI base URL</span>
            <input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" className={inputClass} />
          </label>
        )}
        <div className="space-y-1">
          <label className="block space-y-1 text-sm">
            <span>AI model</span>
            {listed && !other && (model === "" || listed.some((entry) => entry.id === model)) ? (
              <select
                value={model}
                onChange={(event) => (event.target.value === otherModel ? (setOther(true), setModel("")) : setModel(event.target.value))}
                className={inputClass}
              >
                <option value="">Choose a model</option>
                {listed.map((entry) => (
                  <option key={entry.id} value={entry.id}>{entry.id}</option>
                ))}
                <option value={otherModel}>Other…</option>
              </select>
            ) : provider && models.loading ? (
              <select disabled className={inputClass}>
                <option>Loading models…</option>
              </select>
            ) : (
              <input value={model} onChange={(event) => setModel(event.target.value)} className={inputClass} />
            )}
          </label>
          {picked && picked.inputPerMTok !== null && (
            <p className="text-xs text-muted-foreground">${picked.inputPerMTok} in · ${picked.outputPerMTok} out per M tokens</p>
          )}
        </div>
        <label className="block space-y-1 text-sm">
          <span>AI API key</span>
          <input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={saved.keyConfigured ? "Saved. Leave blank to keep it" : "Optional"} className={inputClass} />
        </label>
      </fieldset>
      {dropsKey && (
        <p role="status" className="text-xs text-warning">
          Changing the base URL removes the saved key, so it is never sent to another host. Enter the key again to keep using one.
        </p>
      )}
      <div className="flex gap-2">
        <Btn variant="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save AI connection"}</Btn>
        {saved.keyConfigured && <Btn type="button" onClick={(event) => void save(event, true)} disabled={busy}>Clear saved key</Btn>}
        {configured && <Btn type="button" onClick={() => void remove()} disabled={busy}>Remove AI connection</Btn>}
      </div>
    </form>
  );
}
