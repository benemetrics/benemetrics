import { Copy, RotateCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmAction } from "@/components/confirm-action";
import { Btn } from "@/components/ui-kit";
import { useResource } from "@/hooks/use-resource";
import { ApiError } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { abortable, call, client } from "@/lib/client";
import { timeAgoReal } from "@/lib/time";

export function SourceMapTokenPanel({ appId }: { appId: string }) {
  const { data: token, error, loading, reload } = useResource(
    (signal) =>
      call(client.api.apps({ appId })["source-map-token"].get(abortable(signal))).catch(
        (cause: unknown) => {
          if (!(cause instanceof ApiError) || cause.status !== 404) throw cause;
          return null;
        },
      ),
    [appId],
    { fallbackError: "Failed to load the source map token." },
  );
  const [confirming, setConfirming] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);

  const rotate = async () => {
    try {
      const rotated = await call(client.api.apps({ appId })["source-map-token"].rotate.post());
      setRevealed(rotated.token);
      reload();
      toast.success("Source map token rotated");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not rotate token");
    }
  };

  return (
    <div className="panel flex max-w-xl flex-wrap items-center gap-3 p-3 text-xs">
      <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
        <div className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
          Source map token
        </div>
        <div className="mt-0.5 text-muted-foreground">
          Used by build scripts to upload source maps.
        </div>
      </div>
      {loading && !token ? (
        <span className="text-muted-foreground">Loading…</span>
      ) : error ? (
        <>
          <span role="alert" className="text-destructive">
            {error}
          </span>
          <Btn onClick={reload}>Retry</Btn>
        </>
      ) : token ? (
        <>
          <code className="rounded-sm border bg-code px-2 py-1 font-mono">{token.tokenPrefix}…</code>
          <span className="text-muted-foreground">last used {timeAgoReal(token.lastUsedAt)}</span>
          <Btn
            title="Rotate source map token"
            aria-label="Rotate source map token"
            onClick={() => setConfirming(true)}
          >
            <RotateCw className="h-4 w-4" />
          </Btn>
        </>
      ) : (
        <>
          <span className="text-muted-foreground">No token yet</span>
          <Btn variant="primary" onClick={rotate}>
            Create token
          </Btn>
        </>
      )}
      {revealed && (
        <div className="w-full space-y-2 rounded-md border border-warning/40 bg-warning/5 p-3">
          <p className="text-warning">Copy now — this token is shown only once.</p>
          <code className="block break-all rounded-sm bg-code px-2 py-1.5 font-mono">
            {revealed}
          </code>
          <div className="flex gap-2">
            <Btn onClick={() => copyToClipboard(revealed, "Source map token")}>
              <Copy className="h-4 w-4" />
              Copy token
            </Btn>
            <Btn onClick={() => setRevealed(null)}>Done</Btn>
          </div>
        </div>
      )}
      <ConfirmAction
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Rotate source map token?"
        description="Replace the token and reveal the new value once. Update upload scripts after rotation."
        label="Rotate token"
        onConfirm={() => {
          setConfirming(false);
          void rotate();
        }}
      />
    </div>
  );
}
