import type { client, Data } from "./client";
import type { EventItem, Level } from "./data";

export type StoredEventRecord = Data<ReturnType<typeof client.api.apps>["events"]["get"]>["data"][number];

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

export function eventPayloads(envelopeItems: string) {
  const items = JSON.parse(envelopeItems) as Array<{ header: { type: string }; payload: unknown }>;
  const pick = (...types: string[]) =>
    asObject(items.find((item) => types.includes(item.header.type))?.payload);
  return {
    event: pick("event"),
    transaction: pick("transaction"),
    feedback: pick("feedback", "user_feedback"),
    replay: pick("replay_event"),
    session: pick("session"),
    first: items[0]?.payload as Record<string, unknown> | undefined,
  };
}

export function mainPayload(envelopeItems: string): Record<string, unknown> {
  const { event, transaction, feedback, first } = eventPayloads(envelopeItems);
  return event ?? transaction ?? feedback ?? first ?? {};
}

function titleOf(
  isFeedback: boolean,
  payload: Record<string, unknown> | null,
  replay: Record<string, unknown> | null,
  session: Record<string, unknown> | null,
): string {
  if (isFeedback) return "User feedback";
  if (replay) return `Session replay · segment ${replay["segment_id"] ?? 0}`;
  if (session) return `Session ${asString(session["status"]) ?? "update"}`;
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
  const { event, transaction, feedback, replay, session } = eventPayloads(record.envelopeItems);
  const payload = event ?? transaction ?? replay ?? session;
  const attrs = asObject(session?.["attrs"]);
  const tags = asObject(payload?.["tags"]);
  const contexts = asObject(payload?.["contexts"]);
  const browser = asObject(contexts?.["browser"]);
  const os = asObject(contexts?.["os"]);
  const user = asObject(payload?.["user"]);
  const replayId =
    asString(replay?.["replay_id"]) ?? asString(asObject(contexts?.["replay"])?.["replay_id"]);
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
    title: titleOf(!!feedback, payload, replay, session),
    level: eventLevel(payload, !!(transaction ?? replay ?? session)),
    timestamp: date && !Number.isNaN(date.getTime()) ? date.toISOString() : record.receivedAt,
    release:
      asString(payload?.["release"]) ?? asString(tags?.["release"]) ?? asString(attrs?.["release"]) ?? "",
    environment:
      asString(payload?.["environment"]) ??
      asString(tags?.["environment"]) ??
      asString(attrs?.["environment"]) ??
      "",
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
