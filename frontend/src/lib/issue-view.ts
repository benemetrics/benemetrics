import type { EventItem, Frame, Issue, IssueStatus, Level } from "@/lib/data";

export interface BackendIssue {
  id: string;
  appId: string;
  fingerprint: string;
  title: string;
  culprit: string | null;
  level: string;
  type: "error" | "message";
  firstRelease: string | null;
  lastRelease: string | null;
  status: IssueStatus;
  eventCount: number;
  userCount: number;
  tags: string;
  firstSeen: string;
  lastSeen: string;
  latestEventId: string | null;
}

function issueLevel(level: string): Level {
  return ["fatal", "error", "warning", "info"].includes(level) ? (level as Level) : "error";
}

interface RawFrame {
  filename?: unknown;
  function?: unknown;
  lineno?: unknown;
  colno?: unknown;
  in_app?: unknown;
  context_line?: unknown;
  pre_context?: unknown;
  post_context?: unknown;
}

export function framesFromEventPayload(payload: Record<string, unknown> | null): Frame[] | null {
  const exception = payload?.["exception"] as
    { values?: Array<{ stacktrace?: { frames?: RawFrame[] } }> } | undefined;
  const frames = exception?.values?.[0]?.stacktrace?.frames;
  if (!Array.isArray(frames) || frames.length === 0) return null;

  return [...frames].reverse().map((frame) => {
    const file = typeof frame.filename === "string" ? frame.filename : "unknown";
    const line = typeof frame.lineno === "number" ? frame.lineno : 0;
    const col = typeof frame.colno === "number" ? frame.colno : 0;
    const pre = Array.isArray(frame.pre_context)
      ? frame.pre_context.filter((entry): entry is string => typeof entry === "string")
      : [];
    const post = Array.isArray(frame.post_context)
      ? frame.post_context.filter((entry): entry is string => typeof entry === "string")
      : [];
    const contextLine = typeof frame.context_line === "string" ? frame.context_line : null;
    const context =
      contextLine !== null
        ? [
            ...pre.map((code, index) => ({
              line: Math.max(1, line - pre.length + index),
              code,
            })),
            { line, code: contextLine },
            ...post.map((code, index) => ({ line: line + index + 1, code })),
          ]
        : undefined;
    return {
      file,
      fn: typeof frame.function === "string" && frame.function ? frame.function : "anonymous",
      line,
      col,
      inApp: frame.in_app !== false,
      ...(context ? { context } : {}),
    };
  });
}

export function toIssueView(record: BackendIssue, statusOverride?: IssueStatus): Issue {
  const separator = record.title.indexOf(": ");
  const split = separator > 0 && separator <= 80;
  let tags: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(record.tags);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      tags = Object.fromEntries(
        Object.entries(parsed).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
  } catch {}
  const tag = (key: string): string => tags[key] ?? "";
  return {
    id: record.id,
    shortId: record.fingerprint.slice(0, 8).toUpperCase(),
    type: split ? record.title.slice(0, separator) : "Error",
    message: split ? record.title.slice(separator + 2) : record.title,
    culprit: record.culprit ?? "",
    level: issueLevel(record.level),
    status: statusOverride ?? record.status,
    events: record.eventCount,
    users: record.userCount,
    firstSeen: record.firstSeen,
    lastSeen: record.lastSeen,
    firstSeenRelease: record.firstRelease ?? "",
    frames: [],
    tags: {
      environment: tag("environment"),
      release: tag("release") || (record.lastRelease ?? ""),
      browser: tag("browser"),
      os: tag("os"),
      device: tag("device"),
      flag: tag("flag"),
      handled: tag("handled"),
    },
    assignee: tags["assignee"],
  };
}

export interface IssueOccurrenceRecord {
  messageId: string;
  eventId: string;
  receivedAt: string;
  title: string;
  level: string;
  release: string | null;
  environment: string | null;
  user: string | null;
}

export function occurrencesToEvents(issueId: string, rows: IssueOccurrenceRecord[]): EventItem[] {
  return rows.map((row) => ({
    id: row.eventId,
    issueId,
    title: row.title,
    level: issueLevel(row.level),
    timestamp: row.receivedAt,
    release: row.release ?? "",
    environment: row.environment ?? "",
    user: row.user ?? "anonymous",
    browser: "unknown",
    os: "unknown",
    hasReplay: false,
  }));
}
