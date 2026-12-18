import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Btn, Pill } from "@/components/ui-kit";
import { call, client } from "@/lib/client";
import type { LlmScore } from "@/hooks/use-llm";
import { parseMessages, scoreText } from "@/lib/llm";

export function ScorePills({ scores }: { scores: LlmScore[] }) {
  return (
    <>
      {scores.map((score) => (
        <span key={`${score.name}-${score.source}`} title={score.comment || score.source}>
          <Pill tone={score.value !== null && score.value <= 0 ? "destructive" : "muted"}>
            {scoreText(score)} · {score.source}
          </Pill>
        </span>
      ))}
    </>
  );
}

export function Thumbs({
  appId,
  traceId,
  spanId,
  onScored,
}: {
  appId: string;
  traceId: string;
  spanId: string;
  onScored?: () => void;
}) {
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<boolean | null>(null);
  const send = async (value: boolean) => {
    setSending(true);
    try {
      await call(
        client.api.apps({ appId }).llm.scores.post({
          traceId,
          spanId,
          name: "review",
          value,
          ...(comment.trim() && { comment: comment.trim() }),
        }),
      );
      setSent(value);
      setComment("");
      toast.success("Review saved");
      onScored?.();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save the review");
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Btn aria-label="Good answer" disabled={sending} onClick={() => send(true)}>
        <ThumbsUp className="h-3.5 w-3.5" />
      </Btn>
      <Btn aria-label="Bad answer" disabled={sending} onClick={() => send(false)}>
        <ThumbsDown className="h-3.5 w-3.5" />
      </Btn>
      <input
        aria-label="Comment"
        placeholder="comment (optional)"
        className="min-w-0 flex-1 rounded-md border bg-background px-2.5 py-1.5 text-xs"
        maxLength={2000}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
      />
      {sent !== null && <Pill tone="primary">saved: {sent ? "good" : "bad"}</Pill>}
    </div>
  );
}

export function Messages({ label, value }: { label: string; value: string }) {
  const messages = parseMessages(value);
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-xs text-muted-foreground">{label}</summary>
      {messages ? (
        <div className="mt-1 max-h-96 space-y-2 overflow-auto">
          {messages.map((message, index) => (
            <div key={index} className="rounded-md border bg-code p-2 text-xs">
              <div className="mb-1 font-mono uppercase tracking-wider text-muted-foreground">{message.role}</div>
              <div className="whitespace-pre-wrap break-words">{message.text}</div>
            </div>
          ))}
        </div>
      ) : (
        <pre className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-code p-2 font-mono text-xs">
          {value}
        </pre>
      )}
    </details>
  );
}
