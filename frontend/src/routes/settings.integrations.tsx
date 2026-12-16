import { useState } from "react";
import { Plug } from "lucide-react";
import { toast } from "sonner";
import { Btn } from "@/components/ui-kit";
import { ConfirmAction } from "@/components/confirm-action";
import { useLinearConnection } from "@/hooks/use-connections";
import { call, client } from "@/lib/client";

export default function IntegrationsPage() {
  const { connection, loading, error: loadError, reload } = useLinearConnection();
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState(false);

  if (loading) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading integrations…</div>;
  }
  if (loadError) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{loadError}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      if (connection) await call(client.api.settings.connections({ id: connection.id }).patch({ apiKey }));
      else await call(client.api.settings.connections.post({ name: "Linear", type: "linear", apiKey }));
      setApiKey("");
      toast.success(connection ? "Linear key replaced" : "Linear connected");
      reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save the key.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!connection) return;
    try {
      await call(client.api.settings.connections({ id: connection.id }).delete());
      toast.success("Linear disconnected");
      reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Unable to remove the connection.");
    }
  };

  return (
    <section className="space-y-6">
      <title>Integrations — benemetrics</title>
      <div className="flex items-center gap-3">
        <Plug className="h-5 w-5 text-muted-foreground" />
        <h2 className="font-semibold">Linear</h2>
      </div>
      <p className="max-w-lg text-sm text-muted-foreground">
        With a Linear API key, an issue page finds the ticket already created for it and links to it,
        instead of offering to create another. The key is never shown again. Use a key from a dedicated
        Linear user: a personal key acts as the person who made it.
      </p>
      <dl className="max-w-lg space-y-3 border-y py-4 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Status</dt>
          <dd>{connection ? "Connected" : "Not connected"}</dd>
        </div>
      </dl>
      <form className="max-w-lg space-y-3" onSubmit={(e) => void save(e)}>
        <label htmlFor="linear-api-key" className="block text-sm font-medium">
          {connection ? "New API key" : "API key"}
        </label>
        <input
          id="linear-api-key"
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
        />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Btn type="submit" variant="primary" disabled={saving || !apiKey}>
            {connection ? "Replace key" : "Connect"}
          </Btn>
          {connection && (
            <Btn type="button" variant="danger" onClick={() => setRemoving(true)}>
              Remove connection
            </Btn>
          )}
        </div>
      </form>
      <ConfirmAction
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => void remove()}
        title="Remove the Linear connection"
        description="Issue pages stop looking for Linear tickets until a key is connected again."
        label="Remove"
        danger
      />
    </section>
  );
}
