import { useState } from "react";
import { BellRing, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { connectionComplete } from "shared/alert-connections";
import { Btn, Pill } from "@/components/ui-kit";
import { ConfirmAction } from "@/components/confirm-action";
import { call, client, type Data } from "@/lib/client";
import { channelTypes, connectionFields } from "@/lib/channels";
import type { ChannelType } from "@/lib/data";
import { useAlertConnections } from "@/hooks/use-alert-connections";
import { cn } from "@/lib/utils";

type AlertConnection = Data<typeof client.api.settings["alert-connections"]["get"]>[number];

const inputClass =
  "w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

function ConnectionForm({
  connection,
  onDone,
  onCancel,
}: {
  connection?: AlertConnection;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [type, setType] = useState<ChannelType>((connection?.type as ChannelType) ?? "slack");
  const [name, setName] = useState(connection?.name ?? "");
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(connection?.config ?? {}).map(([key, value]) => [key, String(value)])),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const fields = connectionFields[type];
  const filled = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim() !== ""));
  const stored = Object.fromEntries((connection?.secretsConfigured ?? []).map((key) => [key, "x"]));

  const save = async () => {
    setError("");
    setSaving(true);
    try {
      const config = Object.fromEntries(fields.filter((field) => !field.secret && field.key in filled).map((field) => [field.key, filled[field.key]]));
      const secrets = Object.fromEntries(fields.filter((field) => field.secret && field.key in filled).map((field) => [field.key, filled[field.key]]));
      if (connection)
        await call(client.api.settings["alert-connections"]({ id: connection.id }).patch({ type, name: name.trim(), config, ...(Object.keys(secrets).length > 0 && { secrets }) }));
      else await call(client.api.settings["alert-connections"].post({ name: name.trim(), type, config, secrets }));
      toast.success(connection ? "Connection updated" : "Connection added");
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save the connection.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="panel max-w-lg space-y-3 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3 className="font-semibold">{connection ? "Edit alert connection" : "New alert connection"}</h3>
      {!connection && (
        <div className="flex flex-wrap gap-2">
          {channelTypes.map((t) => (
            <Btn
              type="button"
              key={t}
              onClick={() => {
                setType(t);
                setValues({});
              }}
              className={cn(
                "rounded-sm border px-2 py-1 text-xs capitalize",
                type === t ? "border-primary text-primary" : "text-muted-foreground",
              )}
            >
              {t}
            </Btn>
          ))}
        </div>
      )}
      <label className="block space-y-1 text-xs text-muted-foreground">
        Connection name
        <input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} className={inputClass} />
      </label>
      {fields.map((field) => (
        <label key={field.key} className="block space-y-1 text-xs text-muted-foreground">
          {`${field.label}${field.optional ? " (optional)" : ""}`}
          <input
            type={field.secret ? "password" : "text"}
            autoComplete="off"
            value={values[field.key] ?? ""}
            onChange={(e) => setValues({ ...values, [field.key]: e.target.value })}
            placeholder={connection?.secretsConfigured.includes(field.key) ? "Saved — type to replace, blank keeps it" : field.placeholder}
            className={cn(inputClass, "font-mono text-xs")}
          />
        </label>
      ))}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Btn type="button" onClick={onCancel}>
          Cancel
        </Btn>
        <Btn type="submit" variant="primary" disabled={saving || !name.trim() || !connectionComplete(type, { ...stored, ...filled })}>
          Save connection
        </Btn>
      </div>
    </form>
  );
}

export function AlertConnections() {
  const { data, error, reload } = useAlertConnections();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AlertConnection | null>(null);
  const [removing, setRemoving] = useState<AlertConnection | null>(null);
  const [removeError, setRemoveError] = useState("");

  const done = () => {
    setAdding(false);
    setEditing(null);
    reload();
  };

  return (
    <section className="space-y-4">
      <div className="flex items-center gap-3">
        <BellRing className="h-5 w-5 text-muted-foreground" />
        <h2 className="font-semibold">Alert connections</h2>
        <Btn
          className="ml-auto"
          onClick={() => {
            setEditing(null);
            setAdding(true);
          }}
        >
          <Plus className="h-4 w-4" />
          Add connection
        </Btn>
      </div>
      <p className="max-w-lg text-sm text-muted-foreground">
        Credentials for alert channels. A project's channel picks one of these and never sees the credentials.
      </p>
      {(adding || editing) && <ConnectionForm key={editing?.id ?? "new"} connection={editing ?? undefined} onDone={done} onCancel={() => { setAdding(false); setEditing(null); }} />}
      {(error || removeError) && (
        <p role="alert" className="text-sm text-destructive">
          {removeError || error}
        </p>
      )}
      {data?.length === 0 && <div className="panel max-w-lg p-6 text-center text-sm text-muted-foreground">No connections yet.</div>}
      <div className="panel max-w-lg divide-y">
        {data?.map((connection) => (
          <div key={connection.id} className="flex items-center gap-3 p-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{connection.name}</div>
              <div className="truncate font-mono text-xs text-muted-foreground">
                {Object.entries(connection.config).map(([key, value]) => `${key} ${String(value)}`).join(" · ")}
                {connection.secretsConfigured.length > 0 && ` · ${connection.secretsConfigured.join(", ")} set`}
              </div>
            </div>
            <Pill tone="primary">{connection.type}</Pill>
            <Btn aria-label={`Edit ${connection.name}`} onClick={() => { setAdding(false); setEditing(connection); }}>
              <Pencil className="h-3.5 w-3.5" />
            </Btn>
            <Btn aria-label={`Remove ${connection.name}`} variant="danger" onClick={() => { setRemoveError(""); setRemoving(connection); }}>
              <Trash2 className="h-3.5 w-3.5" />
            </Btn>
          </div>
        ))}
      </div>
      <ConfirmAction
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name ?? "connection"}?`}
        description="A connection that channels still use cannot be removed."
        label="Remove"
        danger
        onConfirm={async () => {
          if (!removing) return;
          try {
            await call(client.api.settings["alert-connections"]({ id: removing.id }).delete());
            setRemoving(null);
            reload();
          } catch (cause) {
            setRemoving(null);
            setRemoveError(cause instanceof Error ? cause.message : "Unable to remove the connection.");
          }
        }}
      />
    </section>
  );
}
