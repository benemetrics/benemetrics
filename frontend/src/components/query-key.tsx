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
    { fallbackError: "Failed to load the API key." },
  );
  const [action, setAction] = useState<Action>(null);
  const [revealed, setRevealed] = useState<string | null>(null);

  const rotate = async () => {
    try {
      const rotated = await call(client.api.apps({ appId })["query-key"].rotate.post());
      setRevealed(rotated.token);
      reload();
      toast.success("API key rotated");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not rotate the API key");
    }
  };

  const revoke = async () => {
    try {
      await call(client.api.apps({ appId })["query-key"].delete());
      setRevealed(null);
      reload();
      toast.success("API key revoked");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not revoke the API key");
    }
  };

  const example = `curl "${window.location.origin}/api/apps/${appId}/metrics/stats?metric=duration" \\
  -H "Authorization: ApiKey ${revealed ?? "YOUR_API_KEY"}"`;

  return (
    <div className="panel flex flex-wrap items-center gap-3 p-3 text-xs">
      <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
        <div className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
          API key
        </div>
        <div className="mt-0.5 text-muted-foreground">
          Lets scripts read this app&apos;s metrics (p99, crash-free) and releases.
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
            title="Rotate API key"
            aria-label="Rotate API key"
            onClick={() => setAction("rotate")}
          >
            <RotateCw className="h-4 w-4" />
          </Btn>
          <Btn
            title="Revoke API key"
            aria-label="Revoke API key"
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
            <Btn onClick={() => copyToClipboard(revealed, "API key")}>
              <Copy className="h-4 w-4" />
              Copy key
            </Btn>
            <Btn onClick={() => setRevealed(null)}>Done</Btn>
          </div>
        </div>
      )}
      {key && (
        <div className="w-full space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
              Example
            </span>
            <Btn onClick={() => copyToClipboard(example, "Example")}>
              <Copy className="h-4 w-4" />
              Copy
            </Btn>
          </div>
          <pre
            data-testid="api-key-example"
            className="overflow-x-auto rounded-sm bg-code px-2 py-1.5 font-mono"
          >
            {example}
          </pre>
          <p className="text-muted-foreground">
            Under <code className="font-mono">/api/apps/{appId}/</code>: metrics/stats,
            metrics/series, metrics/breakdown (p50–p99 of any metric), crash-free, releases,
            releases/totals, measurements.
          </p>
        </div>
      )}
      <ConfirmAction
        open={action === "rotate"}
        onClose={() => setAction(null)}
        title="Rotate API key?"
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
        title="Revoke API key?"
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
