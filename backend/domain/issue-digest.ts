import { isErrorEvent, stringTags, validRelease, type ParsedItem } from "./envelope";
import type { SentryEvent } from "../protocol/sentry";

type Exception = NonNullable<NonNullable<SentryEvent["exception"]>["values"]>[number];

export interface IssueDigest {
  eventId: string;
  fingerprint: string;
  title: string;
  culprit: string | null;
  level: string;
  type: "error" | "message";
  release: string | null;
  environment: string | null;
  user: string | null;
  replayId: string | null;
  tags: Record<string, string>;
}

// The newest in_app frame with a filename, else the newest frame with a
// filename, else the last frame (SDKs send frames oldest-first).
const crashFrame = (frames: NonNullable<Exception["stacktrace"]>["frames"] = []) =>
  frames.findLast((frame) => frame.in_app === true && frame.filename) ??
  frames.findLast((frame) => frame.filename) ??
  frames.at(-1);

const topException = (event: SentryEvent) => event.exception?.values?.[0];

function defaultFingerprint(event: SentryEvent): string {
  const top = topException(event);
  if (!top)
    return event.message?.trim() ? `msg:${event.message.slice(0, 200)}` : "unknown";
  const frame = crashFrame(top.stacktrace?.frames);
  return frame
    ? `${top.type ?? "Error"}@${frame.filename ?? ""}:${frame.function ?? ""}`
    : "unknown";
}

// Capped: the fingerprint is part of a unique Postgres index, whose entries
// cannot exceed ~2.7 KB. A longer one fails the issue insert, and the events
// consumer would retry that message forever.
export function issueFingerprint(event: SentryEvent): string {
  const fallback = defaultFingerprint(event);
  // An explicit fingerprint is a list of components; `{{ default }}`
  // stands for the default component and the rest join with `::`.
  return (
    event.fingerprint?.length
      ? event.fingerprint
          .map((component) => {
            const value = String(component);
            return value.trim() === "{{ default }}" ? fallback : value;
          })
          .join("::")
      : fallback
  ).slice(0, 500);
}

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export function issueDigest(event: SentryEvent): IssueDigest {
  const top = topException(event);
  const frame = crashFrame(top?.stacktrace?.frames);
  const level = event.level?.toLowerCase() ?? "";
  const user = typeof event.user === "string" ? { id: event.user } : event.user;
  return {
    eventId: nonEmpty(event.event_id) ? event.event_id : crypto.randomUUID(),
    fingerprint: issueFingerprint(event),
    title: top
      ? `${top.type ?? "Error"}: ${top.value ?? ""}`.trim()
      : event.message?.trim()
        ? event.message.slice(0, 200)
        : issueFingerprint(event),
    culprit:
      event.culprit ||
      (frame?.filename ? `${frame.filename}:${frame.lineno ?? 1}` : null),
    level: ["fatal", "error", "warning", "info", "debug"].includes(level)
      ? level
      : "error",
    type: top ? "error" : "message",
    release: validRelease(event.release),
    environment: event.environment || null,
    user: [user?.id, user?.email, user?.username].find(nonEmpty) ?? null,
    replayId: event.contexts?.replay?.replay_id || null,
    tags: stringTags(event.tags),
  };
}

export const extractIssueDigests = (items: ParsedItem[]): IssueDigest[] =>
  items.filter(isErrorEvent).map(({ payload }) => issueDigest(payload));
