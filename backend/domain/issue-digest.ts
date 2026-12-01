import type { ItemHeader } from "../protocol/item-header";
import { validRelease } from "./envelope";

interface ExceptionFrame {
  filename?: string;
  function?: string;
  lineno?: number;
  in_app?: boolean;
}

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
function crashFrame(
  frames: ExceptionFrame[] | undefined,
): ExceptionFrame | undefined {
  if (!Array.isArray(frames) || frames.length === 0) return undefined;
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index];
    if (frame?.in_app === true && frame.filename) return frame;
  }
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index];
    if (frame?.filename) return frame;
  }
  return frames[frames.length - 1];
}

interface ExceptionValue {
  type?: string;
  value?: string;
  stacktrace?: { frames?: ExceptionFrame[] };
}

function topException(
  payload: Record<string, unknown>,
): ExceptionValue | undefined {
  return (payload.exception as { values?: ExceptionValue[] } | undefined)
    ?.values?.[0];
}

function defaultFingerprint(payload: Record<string, unknown>): string {
  const top = topException(payload);
  if (!top) {
    const message = payload.message;
    return typeof message === "string" && message.trim()
      ? `msg:${message.slice(0, 200)}`
      : "unknown";
  }
  const frame = crashFrame(top.stacktrace?.frames);
  return frame
    ? `${top.type ?? "Error"}@${frame.filename ?? ""}:${frame.function ?? ""}`
    : "unknown";
}

// Capped: the fingerprint is part of a unique Postgres index, whose entries
// cannot exceed ~2.7 KB. A longer one fails the issue insert, and the events
// consumer would retry that message forever.
export function issueFingerprint(payload: Record<string, unknown>): string {
  const fallback = defaultFingerprint(payload);
  // An explicit fingerprint is a list of components; `{{ default }}`
  // stands for the default component and the rest join with `::`.
  const fingerprint =
    Array.isArray(payload.fingerprint) && payload.fingerprint.length > 0
      ? payload.fingerprint
          .map((component) => {
            const value = String(component);
            return value.trim() === "{{ default }}" ? fallback : value;
          })
          .join("::")
      : fallback;
  return fingerprint.slice(0, 500);
}

export function issueDigest(payload: Record<string, unknown>): IssueDigest {
  const top = topException(payload);
  const frame = crashFrame(top?.stacktrace?.frames);
  const level =
    typeof payload.level === "string" ? payload.level.toLowerCase() : "";
  const user = payload.user as
    { id?: unknown; email?: unknown; username?: unknown } | undefined;
  const replayId = (payload.contexts as { replay?: { replay_id?: unknown } })
    ?.replay?.replay_id;
  const tags = payload.tags;
  const nonEmpty = (value: unknown): value is string =>
    typeof value === "string" && value.length > 0;
  return {
    eventId: nonEmpty(payload.event_id)
      ? payload.event_id
      : crypto.randomUUID(),
    fingerprint: issueFingerprint(payload),
    title: top
      ? `${top.type ?? "Error"}: ${top.value ?? ""}`.trim()
      : typeof payload.message === "string" && payload.message.trim()
        ? payload.message.slice(0, 200)
        : issueFingerprint(payload),
    culprit: nonEmpty(payload.culprit)
      ? payload.culprit
      : frame?.filename
        ? `${frame.filename}:${frame.lineno ?? 1}`
        : null,
    level: ["fatal", "error", "warning", "info", "debug"].includes(level)
      ? level
      : "error",
    type: top ? "error" : "message",
    release: validRelease(payload.release),
    environment: nonEmpty(payload.environment) ? payload.environment : null,
    user: [user?.id, user?.email, user?.username].find(nonEmpty) ?? null,
    replayId: nonEmpty(replayId) ? replayId : null,
    tags:
      tags && typeof tags === "object" && !Array.isArray(tags)
        ? Object.fromEntries(
            Object.entries(tags as Record<string, unknown>)
              .filter(([, value]) =>
                ["string", "number", "boolean"].includes(typeof value),
              )
              .map(([key, value]) => [key, String(value)]),
          )
        : {},
  };
}

export function extractIssueDigests(
  items: Array<{ header: ItemHeader; payload: unknown }>,
): IssueDigest[] {
  return items
    .filter(
      (item) =>
        item.header.type === "event" &&
        !!item.payload &&
        typeof item.payload === "object",
    )
    .map((item) => issueDigest(item.payload as Record<string, unknown>));
}
