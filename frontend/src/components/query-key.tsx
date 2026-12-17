import { Copy, RotateCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmAction } from "@/components/confirm-action";
import { Btn } from "@/components/ui-kit";
import { useResource } from "@/hooks/use-resource";
import { ApiError } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { abortable, call, client } from "@/lib/client";
import { timeAgoReal } from "@/lib/time";

type Action = "rotate" | "revoke" | null;

export function QueryKeyPanel({ appId }: { appId: string }) {
  const { data: key, error, loading, reload } = useResource(
    (signal) =>
      call(client.api.apps({ appId })["query-key"].get(abortable(signal))).catch(
        (cause: unknown) => {
          if (!(cause instanceof ApiError) || cause.status !== 404) throw cause;
          return null;
        },
      ),
    [appId],
    { fallbackError: "Failed to load the query key." },
  );
  const [action, setAction] = useState<Action>(null);
  const [revealed, setRevealed] = useState<string | null>(null);

  const rotate = async () => {
    try {
      const rotated = await call(client.api.apps({ appId })["query-key"].rotate.post());
      setRevealed(rotated.token);
      reload();
      toast.success("Query key rotated");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not rotate the query key");
    }
  };

  const revoke = async () => {
    try {
      await call(client.api.apps({ appId })["query-key"].delete());
      setRevealed(null);
      reload();
      toast.success("Query key revoked");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not revoke the query key");
    }
  };

  return (
    <div className="panel flex flex-wrap items-center gap-3 p-3 text-xs">
      <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
        <div className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
          Query key
        </div>
        <div className="mt-0.5 text-muted-foreground">
          Lets scripts and notebooks run read-only SQL on this app&apos;s data with{" "}
          <code className="font-mono">POST /api/query</code>.
        </div>
      </div>
      {loading && !key ? (
        <span className="text-muted-foreground">Loading…</span>
      ) : error ? (
        <>
          <span role="alert" className="text-destructive">
            {error}
          </span>
          <Btn onClick={reload}>Retry</Btn>
        </>
      ) : key ? (
        <>
          <code className="rounded-sm border bg-code px-2 py-1 font-mono">{key.tokenPrefix}…</code>
          <span className="text-muted-foreground">last used {timeAgoReal(key.lastUsedAt)}</span>
          <Btn
            title="Rotate query key"
            aria-label="Rotate query key"
            onClick={() => setAction("rotate")}
          >
            <RotateCw className="h-4 w-4" />
          </Btn>
          <Btn
            title="Revoke query key"
            aria-label="Revoke query key"
            onClick={() => setAction("revoke")}
          >
            <Trash2 className="h-4 w-4" />
          </Btn>
        </>
      ) : (
        <>
          <span className="text-muted-foreground">No key yet</span>
          <Btn variant="primary" onClick={rotate}>
            Create key
          </Btn>
        </>
      )}
      {revealed && (
        <div className="w-full space-y-2 rounded-md border border-warning/40 bg-warning/5 p-3">
          <p className="text-warning">Copy now — this key is shown only once.</p>
          <code className="block break-all rounded-sm bg-code px-2 py-1.5 font-mono">
            {revealed}
          </code>
          <div className="flex gap-2">
            <Btn onClick={() => copyToClipboard(revealed, "Query key")}>
              <Copy className="h-4 w-4" />
              Copy key
            </Btn>
            <Btn onClick={() => setRevealed(null)}>Done</Btn>
          </div>
        </div>
      )}
      <ConfirmAction
        open={action === "rotate"}
        onClose={() => setAction(null)}
        title="Rotate query key?"
        description="Replace the key and reveal the new value once. Scripts using the old key stop working."
        label="Rotate key"
        onConfirm={() => {
          setAction(null);
          void rotate();
        }}
      />
      <ConfirmAction
        open={action === "revoke"}
        onClose={() => setAction(null)}
        title="Revoke query key?"
        description="Scripts using this key stop working at once."
        label="Revoke key"
        danger
        onConfirm={() => {
          setAction(null);
          void revoke();
        }}
      />
    </div>
  );
}
