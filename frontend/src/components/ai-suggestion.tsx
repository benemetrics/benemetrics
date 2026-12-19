import { useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import { call, client } from "@/lib/client";
import { useAiModel, useSuggestion } from "@/hooks/use-ai";
import { Btn, Skeleton } from "@/components/ui-kit";

interface Props {
  appId: string;
  issueId: string;
  canWrite: boolean;
}

export function AiSuggestion(props: Props) {
  const { data } = useAiModel();
  return data?.model
    ? <SuggestionCard key={`${props.appId}/${props.issueId}`} {...props} />
    : null;
}

function SuggestionCard({ appId, issueId, canWrite }: Props) {
  const { data, error, loading, notFound, reload } = useSuggestion(appId, issueId);
  const [submitting, setSubmitting] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const pending = !notFound && data?.text === null;
  const failed = notFound && (accepted || data?.text === null);

  useEffect(() => {
    if (!loading && !notFound && data?.text) setAccepted(false);
  }, [data, loading, notFound]);

  async function generate() {
    setSubmitting(true);
    setLimited(false);
    setPostError(null);
    try {
      await call(client.api.apps({ appId }).issues({ id: issueId }).suggestion.post());
      setAccepted(true);
      reload();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 429) setLimited(true);
      else setPostError("Could not request a suggestion. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (notFound && !canWrite && !failed) return null;
  const text = notFound ? null : data?.text;
  return (
    <section aria-label="AI fix suggestion" className="space-y-2 rounded-md border border-l-2 border-l-primary/50 bg-muted/25 px-3 py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">AI fix suggestion</h3>
        {text && <span className="break-all font-mono text-[11px] text-muted-foreground">{data?.model}</span>}
      </div>
      {error ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">Could not load the suggestion.</p>
          <Btn onClick={reload}>Retry</Btn>
        </div>
      ) : pending || submitting || (loading && accepted) ? (
        <p role="status" className="text-sm text-muted-foreground">Generating…</p>
      ) : loading && !data ? (
        <Skeleton className="h-8 w-full" />
      ) : (
        <>
          {text && <p className="whitespace-pre-wrap break-words text-sm">{text}</p>}
          {failed && <p role="alert" className="text-sm text-destructive">The AI endpoint failed. Try again.</p>}
          {postError && <p role="alert" className="text-sm text-destructive">{postError}</p>}
          {limited && (
            <p role="status" className="text-sm text-muted-foreground">Daily limit reached for this app</p>
          )}
          {canWrite && (
            <Btn onClick={generate}>{limited ? "Try again" : text ? "Regenerate" : "Suggest a fix"}</Btn>
          )}
        </>
      )}
    </section>
  );
}
