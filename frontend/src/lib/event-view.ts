import type { EventItem, Level } from "./data";

export interface StoredEventRecord {
  id: string;
  receivedAt: string;
  itemTypes: string[];
  event: Record<string, unknown> | null;
  transaction: Record<string, unknown> | null;
  feedback: unknown;
}

export interface EventView extends EventItem {
  replayId?: string;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function titleOf(record: StoredEventRecord, payload: Record<string, unknown> | null): string {
  if (record.feedback) return "User feedback";
  const exception = asObject(payload?.["exception"]);
  const values = exception?.["values"];
  const first = Array.isArray(values) ? asObject(values[0]) : null;
  const type = asString(first?.["type"]);
  const value = asString(first?.["value"]);
  if (type && value) return `${type}: ${value}`;
  if (value) return value;
  const message = asString(payload?.["message"]);
  if (message) return message;
  const logentry = asObject(payload?.["logentry"]);
  const logMessage = asString(logentry?.["message"]);
  if (logMessage) return logMessage;
  const transaction = asString(payload?.["transaction"]);
  if (transaction) {
    const op = asString(payload?.["op"]);
    return op ? `${transaction} (${op})` : transaction;
  }
  return "Event";
}

// Mirrored by the ClickHouse `level` column the Events tab filters on
// (clickhouse/schema/events.ts): debug reads as info, and a missing or unknown
// level is info for a transaction and error for anything else.
export function eventLevel(
  payload: Record<string, unknown> | null | undefined,
  isTransaction: boolean,
): Level {
  const level = payload?.["level"];
  if (level === "debug") return "info";
  if (typeof level === "string" && ["fatal", "error", "warning", "info"].includes(level))
    return level as Level;
  return isTransaction ? "info" : "error";
}

export function toEventView(record: StoredEventRecord): EventView {
  const payload = record.event ?? record.transaction ?? null;
  const tags = asObject(payload?.["tags"]);
  const contexts = asObject(payload?.["contexts"]);
  const browser = asObject(contexts?.["browser"]);
  const os = asObject(contexts?.["os"]);
  const user = asObject(payload?.["user"]);
  const replayId = asString(asObject(contexts?.["replay"])?.["replay_id"]);
  const rawTimestamp = payload?.["timestamp"];
  const date =
    typeof rawTimestamp === "number"
      ? new Date(rawTimestamp > 1e12 ? rawTimestamp : rawTimestamp * 1000)
      : typeof rawTimestamp === "string"
        ? new Date(rawTimestamp)
        : null;

  return {
    id: record.id,
    issueId: "",
    title: titleOf(record, payload),
    level: eventLevel(payload, !!record.transaction),
    timestamp: date && !Number.isNaN(date.getTime()) ? date.toISOString() : record.receivedAt,
    release: asString(payload?.["release"]) ?? asString(tags?.["release"]) ?? "",
    environment: asString(payload?.["environment"]) ?? asString(tags?.["environment"]) ?? "",
    user:
      asString(user?.["email"]) ??
      asString(user?.["username"]) ??
      asString(user?.["id"]) ??
      "anonymous",
    browser:
      [asString(browser?.["name"]), asString(browser?.["version"])].filter(Boolean).join(" ") ||
      asString(tags?.["browser"]) ||
      "unknown",
    os:
      [asString(os?.["name"]), asString(os?.["version"])].filter(Boolean).join(" ") ||
      asString(tags?.["os"]) ||
      "unknown",
    hasReplay: Boolean(replayId),
    ...(replayId ? { replayId } : {}),
  };
}
