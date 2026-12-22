import { isValidElement, useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import Markdown, { type Components } from "react-markdown";
import { ApiError } from "@/lib/api";
import { abortable, call, client } from "@/lib/client";
import { repoLink, repoPath } from "@/lib/repo-link";
import { DiffBlock, diffFile } from "@/components/diff-block";
import { useResource } from "@/hooks/use-resource";
import { useLive } from "@/hooks/use-live";
import { useAiModel, useAiTracking, useSuggestion } from "@/hooks/use-ai";
import { Link } from "@/components/app-link";
import { Btn, Skeleton } from "@/components/ui-kit";
import { cn } from "@/lib/utils";

type Repo = { repoUrl: string | null; repoBranch: string | null };

interface Props {
  appId: string;
  issueId: string;
  canWrite: boolean;
  isAdmin?: boolean;
  repo?: Repo;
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
  code: (props) => <code {...props} className="rounded bg-code px-1 py-0.5 font-mono text-[0.85em]" />,
  a: ({ children }) => <>{children}</>,
};

type Ref = { path: string; from: number; to: number };

function Answer({ text, refs, commit, repo }: { text: string; refs: Ref[]; commit: string | null; repo?: Repo }) {
  const components: Components = {
    ...markdown,
    pre: ({ children }) => {
      const code = isValidElement<{ className?: string; children?: string }>(children) ? children.props : undefined;
      if (!code?.className?.includes("language-diff")) return <pre className="overflow-x-auto rounded-md border bg-code px-3 py-2 font-mono text-xs [&_code]:bg-transparent [&_code]:p-0">{children}</pre>;
      const body = String(code.children ?? "");
      const file = diffFile(body);
      const ref = file && refs.find((ref) => {
        const path = repoPath(ref.path);
        return path && (path === file || path.endsWith(`/${file}`) || file.endsWith(`/${path}`));
      });
      const href = ref && repo?.repoUrl ? repoLink(repo.repoUrl, commit ?? repo.repoBranch ?? "main", ref.path, ref.from, ref.to) : null;
      return <DiffBlock text={body} href={href ?? undefined} note={href && !commit ? `on ${repo?.repoBranch ?? "main"}, may differ from the failing revision` : undefined} />;
    },
  };
  return <div className="space-y-2 text-sm"><Markdown components={components} disallowedElements={["img"]} unwrapDisallowed>{text}</Markdown></div>;
}

function CallLink({ generationId }: { generationId: string }) {
  const { data } = useAiTracking();
  return data ? (
    <Link
      to="/projects/$projectId/apps/$appId/traces/$traceId"
      params={{ projectId: data.projectId, appId: data.appId, traceId: generationId.replaceAll("-", "") }}
      className="font-mono text-[11px] text-muted-foreground underline hover:text-foreground"
    >
      View call
    </Link>
  ) : null;
}

function SuggestionCard({ appId, issueId, canWrite, isAdmin, repo }: Props) {
  const { data, error, loading, notFound, reload } = useSuggestion(appId, issueId);
  const [submitting, setSubmitting] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const [streamed, setStreamed] = useState({ key: "", text: "" });
  const failed = !notFound && data?.failed === true;
  const pending = !notFound && data?.text === null && !failed;
  useLive<{ receivedAt: string; generationId: string; attempt: number; offset: number; text: string }>(
    pending ? `/api/apps/${appId}/issues/${issueId}/suggestion/stream` : undefined,
    (line) =>
      setStreamed((current) => {
        const key = `${line.generationId}:${line.attempt}`;
        const text = current.key === key ? current.text : "";
        return line.offset > text.length ? current : { key, text: text + line.text.slice(text.length - line.offset) };
      }),
  );

  useEffect(() => {
    if (!loading && !notFound && data?.text) setAccepted(false);
  }, [data, loading, notFound]);

  async function generate() {
    setSubmitting(true);
    setStreamed({ key: "", text: "" });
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

  if (notFound && !canWrite) return null;
  const text = notFound ? null : data?.text;
  const busy = !error && (pending || submitting || (loading && accepted));
  return (
    <section aria-label="AI fix suggestion" className="ai-card space-y-2 rounded-lg px-3.5 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <Sparkles aria-hidden className={cn("h-4 w-4 text-[oklch(0.66_0.22_300)]", busy && "ai-twinkle")} />
          <span className="ai-text">AI fix suggestion</span>
        </h3>
        {text && (
          <span className="flex items-baseline gap-3">
            {isAdmin && data?.generationId && <CallLink generationId={data.generationId} />}
            <span className="break-all font-mono text-[11px] text-muted-foreground">{data?.model}</span>
          </span>
        )}
      </div>
      {error ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">Could not load the suggestion.</p>
          <Btn onClick={reload}>Retry</Btn>
        </div>
      ) : busy ? (
        <div className="space-y-1">
          {streamed.text && <Answer text={streamed.text} refs={[]} commit={null} />}
          <p role="status" className="ai-shimmer text-sm">{streamed.text ? "Generating…" : "Thinking…"}</p>
          {data?.error && <p className="text-xs text-muted-foreground">{`The last attempt failed: ${data.error}. Retrying…`}</p>}
          {pending && data && Date.now() - Date.parse(data.createdAt) > 5 * 60_000 && (
            <p className="text-xs text-muted-foreground">This is taking longer than expected. The AI worker may be unavailable.</p>
          )}
        </div>
      ) : loading && !data ? (
        <Skeleton className="h-8 w-full" />
      ) : (
        <>
          {text && <Answer text={text} refs={data?.refs ?? []} commit={data?.commit ?? null} repo={repo} />}
          {failed && <p role="alert" className="text-sm text-destructive">{data?.error ? `Could not generate a suggestion: ${data.error}` : "Could not generate a suggestion."}</p>}
          {postError && <p role="alert" className="text-sm text-destructive">{postError}</p>}
          {limited && (
            <p role="status" className="text-sm text-muted-foreground">Daily limit reached for this app</p>
          )}
          {canWrite && (
            <Btn onClick={generate} className="border-transparent bg-gradient-to-r from-[oklch(0.58_0.22_300)] to-[oklch(0.58_0.18_250)] text-white hover:from-[oklch(0.54_0.22_300)] hover:to-[oklch(0.54_0.18_250)] hover:bg-transparent">
              <Sparkles aria-hidden className="h-3.5 w-3.5" />
              {limited || failed ? "Try again" : text ? "Regenerate" : "Suggest a fix"}
            </Btn>
          )}
        </>
      )}
    </section>
  );
}
