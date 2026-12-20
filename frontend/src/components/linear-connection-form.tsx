import { useState } from "react";
import { toast } from "sonner";
import { Btn } from "@/components/ui-kit";
import { ConfirmAction } from "@/components/confirm-action";
import { call, client } from "@/lib/client";
import type { useConnection } from "@/hooks/use-connections";

type Connection = ReturnType<typeof useConnection>["connection"];

export function LinearConnectionForm({
  connection,
  other,
  reload,
}: {
  connection: Connection;
  other: Connection;
  reload: () => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState(false);
  const [replacing, setReplacing] = useState(false);

  const save = async () => {
    setError("");
    setSaving(true);
    try {
      if (connection) await call(client.api.settings.connections({ id: connection.id }).patch({ apiKey }));
      else {
        if (other) await call(client.api.settings.connections({ id: other.id }).delete());
        await call(client.api.settings.connections.post({ name: "Linear", type: "linear", apiKey })).catch((cause) => {
          if (other) reload();
          throw cause;
        });
      }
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
    <div className="space-y-6">
      <p className="max-w-lg text-sm text-muted-foreground">
        With a Linear API key, an issue page offers Create in Linear and finds the ticket already created for it,
        linking to it instead of offering another. The key is never shown again. Use a key from a dedicated
        Linear user: a personal key acts as the person who made it.
      </p>
      <dl className="max-w-lg space-y-3 border-y py-4 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Status</dt>
          <dd>{connection ? "Connected" : "Not connected"}</dd>
        </div>
      </dl>
      <form
        className="max-w-lg space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (other) setReplacing(true);
          else void save();
        }}
      >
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
        description="Issue pages show no tracker button until one is connected again."
        label="Remove"
        danger
      />
      <ConfirmAction
        open={replacing}
        onClose={() => setReplacing(false)}
        onConfirm={() => void save()}
        title="Replace Jira with Linear"
        description="Issue pages will use Linear from now on. The Jira connection and its token are removed."
        label="Replace"
        danger
      />
    </div>
  );
}
