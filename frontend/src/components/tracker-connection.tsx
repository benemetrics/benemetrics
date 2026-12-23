import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Btn } from "@/components/ui-kit";
import { ConfirmAction } from "@/components/confirm-action";
import { call, client } from "@/lib/client";
import type { useConnection } from "@/hooks/use-connections";

export type Connection = ReturnType<typeof useConnection>["connection"];

export function TrackerConnection({
  name,
  otherName,
  connection,
  other,
  reload,
  intro,
  status,
  fields,
  submitLabel,
  canSubmit,
  update,
  create,
  check,
  saved,
  done,
  failed,
}: {
  name: string;
  otherName: string;
  connection: Connection;
  other: Connection;
  reload: () => void;
  intro: string;
  status?: ReactNode;
  fields: ReactNode;
  submitLabel: string;
  canSubmit: boolean;
  update: () => Promise<unknown>;
  create: () => Promise<unknown>;
  check?: () => Promise<unknown>;
  saved: [updated: string, connected: string];
  done: () => void;
  failed: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState(false);
  const [replacing, setReplacing] = useState(false);

  const save = async () => {
    setError("");
    setBusy(true);
    try {
      if (connection) await update();
      else {
        if (other) {
          await check?.();
          await call(client.api.settings.connections({ id: other.id }).delete());
        }
        await create().catch((cause) => {
          if (other) reload();
          throw cause;
        });
      }
      done();
      toast.success(saved[connection ? 0 : 1]);
      reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : failed);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!connection) return;
    try {
      await call(client.api.settings.connections({ id: connection.id }).delete());
      toast.success(`${name} disconnected`);
      reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Unable to remove the connection.");
    }
  };

  return (
    <div className="space-y-6">
      <p className="max-w-lg text-sm text-muted-foreground">{intro}</p>
      <dl className="max-w-lg space-y-3 border-y py-4 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Status</dt>
          <dd>{connection ? "Connected" : "Not connected"}</dd>
        </div>
        {status}
      </dl>
      <form
        className="max-w-lg space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (other) setReplacing(true);
          else void save();
        }}
      >
        {fields}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Btn type="submit" variant="primary" disabled={busy || !canSubmit}>
            {submitLabel}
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
        title={`Remove the ${name} connection`}
        description="Issue pages show no tracker button until one is connected again."
        label="Remove"
        danger
      />
      <ConfirmAction
        open={replacing}
        onClose={() => setReplacing(false)}
        onConfirm={() => void save()}
        title={`Replace ${otherName} with ${name}`}
        description={`Issue pages will use ${name} from now on. The ${otherName} connection and its ${otherName === "Jira" ? "token" : "key"} are removed.`}
        label="Replace"
        danger
      />
    </div>
  );
}
