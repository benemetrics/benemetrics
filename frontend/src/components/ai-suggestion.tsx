import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import Markdown, { type Components } from "react-markdown";
import { ApiError } from "@/lib/api";
import { call, client } from "@/lib/client";
import { useAiModel, useSuggestion } from "@/hooks/use-ai";
import { Btn, Skeleton } from "@/components/ui-kit";
import { cn } from "@/lib/utils";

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

const markdown: Components = {
  p: (props) => <p {...props} className="break-words" />,
  ul: (props) => <ul {...props} className="list-disc space-y-0.5 pl-5" />,
  ol: (props) => <ol {...props} className="list-decimal space-y-0.5 pl-5" />,
  pre: (props) => <pre {...props} className="overflow-x-auto rounded-md border bg-code px-3 py-2 font-mono text-xs [&_code]:bg-transparent [&_code]:p-0" />,
  code: (props) => <code {...props} className="rounded bg-code px-1 py-0.5 font-mono text-[0.85em]" />,
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" className="text-primary underline" />,
};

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
  const busy = !error && (pending || submitting || (loading && accepted));
  return (
    <section aria-label="AI fix suggestion" className="ai-card space-y-2 rounded-lg px-3.5 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <Sparkles aria-hidden className={cn("h-4 w-4 text-[oklch(0.66_0.22_300)]", busy && "ai-twinkle")} />
          <span className="ai-text">AI fix suggestion</span>
        </h3>
        {text && <span className="break-all font-mono text-[11px] text-muted-foreground">{data?.model}</span>}
      </div>
      {error ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">Could not load the suggestion.</p>
          <Btn onClick={reload}>Retry</Btn>
        </div>
      ) : busy ? (
        <p role="status" className="ai-shimmer text-sm">Generating…</p>
      ) : loading && !data ? (
        <Skeleton className="h-8 w-full" />
      ) : (
        <>
          {text && <div className="space-y-2 text-sm"><Markdown components={markdown}>{text}</Markdown></div>}
          {failed && <p role="alert" className="text-sm text-destructive">The AI endpoint failed. Try again.</p>}
          {postError && <p role="alert" className="text-sm text-destructive">{postError}</p>}
          {limited && (
            <p role="status" className="text-sm text-muted-foreground">Daily limit reached for this app</p>
          )}
          {canWrite && (
            <Btn onClick={generate} className="border-transparent bg-gradient-to-r from-[oklch(0.58_0.22_300)] to-[oklch(0.58_0.18_250)] text-white hover:from-[oklch(0.54_0.22_300)] hover:to-[oklch(0.54_0.18_250)] hover:bg-transparent">
              <Sparkles aria-hidden className="h-3.5 w-3.5" />
              {limited ? "Try again" : text ? "Regenerate" : "Suggest a fix"}
            </Btn>
          )}
        </>
      )}
    </section>
  );
}
