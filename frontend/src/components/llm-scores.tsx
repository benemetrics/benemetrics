import { Save, ThumbsDown, ThumbsUp } from "lucide-react";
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
  scores,
}: {
  appId: string;
  traceId: string;
  spanId: string;
  scores: LlmScore[];
}) {
  const saved = scores.find((score) => score.name === "review" && score.source === "human");
  const [rating, setRating] = useState<boolean | null>(saved?.value == null ? null : saved.value > 0);
  const [savedComment, setSavedComment] = useState(saved?.comment ?? "");
  const [comment, setComment] = useState(savedComment);
  const [sending, setSending] = useState(false);
  const send = async (value: boolean, text: string) => {
    setSending(true);
    try {
      await call(
        client.api.apps({ appId }).llm.scores.post({
          traceId,
          spanId,
          name: "review",
          value,
          ...(text && { comment: text }),
        }),
      );
      setRating(value);
      setSavedComment(text);
      toast.success("Review saved");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save the review");
    } finally {
      setSending(false);
    }
  };
  const rate = (value: boolean, label: string, Icon: typeof ThumbsUp) => (
    <Btn
      aria-label={label}
      aria-pressed={rating === value}
      disabled={sending}
      className={rating === value ? "border-primary bg-primary/15 text-primary" : undefined}
      onClick={() => send(value, savedComment)}
    >
      <Icon className="h-3.5 w-3.5" />
    </Btn>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {rate(true, "Good answer", ThumbsUp)}
      {rate(false, "Bad answer", ThumbsDown)}
      <div className="relative min-w-0 flex-1">
        <input
          aria-label="Comment"
          placeholder="comment (optional)"
          className="w-full rounded-md border bg-background py-1.5 pl-2.5 pr-8 text-xs"
          maxLength={2000}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && comment !== savedComment && rating !== null) void send(rating, comment);
          }}
        />
        {comment !== savedComment && (
          <button
            type="button"
            aria-label="Save comment"
            title={rating === null ? "Rate the call first" : "Save comment"}
            disabled={sending || rating === null}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-primary disabled:opacity-40"
            onClick={() => rating !== null && void send(rating, comment)}
          >
            <Save className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

export function Messages({ label, value }: { label: string; value: string }) {
  const messages = parseMessages(value);
  return (
    <section className="mt-2">
      <h4 className="text-xs text-muted-foreground">{label}</h4>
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
    </section>
  );
}
