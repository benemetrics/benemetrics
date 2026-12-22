import { ElysiaCustomStatusResponse } from "elysia";
import { valid } from "../protocol/valid";
import type { EnvelopeHeader } from "../protocol/envelope-header";
import type { ItemHeader } from "../protocol/item-header";
import {
  sentryCheckIn,
  sentryEnvelopeHeader,
  sentryEvent,
  sentryReplayEvent,
  sentrySession,
  sentrySessions,
  sentrySpan,
  type SentryCheckIn,
  type SentryEvent,
  type SentryReplayEvent,
  type SentrySession,
  type SentrySessions,
  type SentrySpan,
} from "../protocol/sentry";

type ItemOf<Type extends ItemHeader["type"], Payload> = {
  header: ItemHeader & { type: Type };
  payload: Payload;
};

export type EventItem = ItemOf<"event" | "transaction", SentryEvent>;
type SessionItem = ItemOf<"session", SentrySession>;
type SessionsItem = ItemOf<"sessions", SentrySessions>;
export type SpanItem = ItemOf<"span", SentrySpan>;
type CheckInItem = ItemOf<"check_in", SentryCheckIn>;
type ReplayEventItem = ItemOf<"replay_event", SentryReplayEvent>;

export type ParsedItem =
  | EventItem
  | SessionItem
  | SessionsItem
  | SpanItem
  | CheckInItem
  | ReplayEventItem
  | ItemOf<
      Exclude<
        ItemHeader["type"],
        "event" | "transaction" | "session" | "sessions" | "span" | "check_in" | "replay_event"
      >,
      unknown
    >;

const isType =
  <Item extends ParsedItem>(...types: string[]) =>
  (item: ParsedItem): item is Item =>
    types.includes(item.header.type);

export const isEvent = isType<EventItem>("event", "transaction");
export const isErrorEvent = isType<EventItem>("event");
export const isSession = isType<SessionItem>("session");
export const isSessions = isType<SessionsItem>("sessions");
export const isSpan = isType<SpanItem>("span");
const isCheckIn = isType<CheckInItem>("check_in");
export const isReplayEvent = isType<ReplayEventItem>("replay_event");

export interface ParsedEnvelope {
  header: EnvelopeHeader;
  items: ParsedItem[];
}

const payloadSchemas = new Map<string, (payload: unknown) => unknown>([
  ["event", sentryEvent],
  ["transaction", sentryEvent],
  ["session", sentrySession],
  ["sessions", sentrySessions],
  ["span", sentrySpan],
  ["check_in", sentryCheckIn],
  ["replay_event", sentryReplayEvent],
]);

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function looksLikeItemHeader(line: string): boolean {
  try {
    const value = JSON.parse(line) as Record<string, unknown> | null;
    return (
      !!value &&
      typeof value === "object" &&
      typeof value.type === "string" &&
      (typeof value.length === "number" ||
        typeof value.content_type === "string")
    );
  } catch {
    return false;
  }
}

export function parseEnvelope(raw: string): ParsedEnvelope | null {
  try {
    const bytes = new TextEncoder().encode(raw);
    const decoder = new TextDecoder();
    let offset = 0;
    const nextLine = (): string | null => {
      if (offset >= bytes.length) return null;
      const end = bytes.indexOf(0x0a, offset);
      const text = decoder.decode(
        bytes.subarray(offset, end === -1 ? bytes.length : end),
      );
      offset = end === -1 ? bytes.length : end + 1;
      return text;
    };
    const headerLine = nextLine();
    if (headerLine === null) return null;
    const header = JSON.parse(headerLine || "{}") as EnvelopeHeader;
    valid(sentryEnvelopeHeader, header, "envelope header");
    const items: ParsedItem[] = [];
    while (offset < bytes.length) {
      const itemHeaderLine = nextLine();
      if (itemHeaderLine === null) break;
      if (!itemHeaderLine.trim()) continue;
      let itemHeader: ItemHeader;
      try {
        itemHeader = JSON.parse(itemHeaderLine) as ItemHeader;
      } catch {
        break;
      }
      const declared =
        typeof itemHeader.length === "number" && itemHeader.length > 0
          ? itemHeader.length
          : null;
      let payloadText: string;
      if (declared === null) {
        const save = offset;
        const line = nextLine();
        if (line === null) break;
        if (itemHeader.length === 0 && looksLikeItemHeader(line)) {
          offset = save;
          continue;
        }
        payloadText = line;
      } else {
        const end = Math.min(offset + declared, bytes.length);
        const sliced = decoder.decode(bytes.subarray(offset, end));
        payloadText = sliced;
        let consumed = end;
        if (!isJson(sliced)) {
          const lineEnd = bytes.indexOf(0x0a, offset);
          const line = decoder.decode(
            bytes.subarray(offset, lineEnd === -1 ? bytes.length : lineEnd),
          );
          if (isJson(line)) {
            payloadText = line;
            consumed = lineEnd === -1 ? bytes.length : lineEnd + 1;
          }
        }
        offset = consumed;
        if (bytes[offset] === 0x0a) offset += 1;
      }
      let payload: unknown = null;
      try {
        payload = JSON.parse(payloadText);
      } catch {
        payload = payloadText;
      }
      const schema = payloadSchemas.get(itemHeader.type);
      if (schema) valid(schema, payload, `${itemHeader.type} item`);
      items.push({ header: itemHeader, payload } as ParsedItem);
    }
    return { header, items };
  } catch (error) {
    if (error instanceof ElysiaCustomStatusResponse) throw error;
    return null;
  }
}

export const eventEnvelope = (
  payload: SentryEvent,
  type: EventItem["header"]["type"] = "event",
): ParsedEnvelope => ({
  header: { event_id: payload.event_id, sent_at: new Date().toISOString() },
  items: [{ header: { type, content_type: "application/json" }, payload }],
});

export const extractEventId = ({
  header,
  items,
}: {
  header: EnvelopeHeader;
  items: ParsedItem[];
}): string =>
  [
    header.event_id,
    ...items.filter(isEvent).map(({ payload }) => payload.event_id),
    ...items.filter(isSpan).map(({ payload }) => payload.span_id),
    ...items.filter(isCheckIn).map(({ payload }) => payload.check_in_id),
  ].find(Boolean) ?? crypto.randomUUID();

export const stringTags = (tags: SentryEvent["tags"]): Record<string, string> =>
  Object.fromEntries(
    Object.entries((Array.isArray(tags) ? undefined : tags) ?? {})
      .filter(([, value]) => ["string", "number", "boolean"].includes(typeof value))
      .map(([key, value]) => [key, String(value)]),
  );

export function validRelease(value: unknown): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 200 &&
    !/["\x00-\x1f]/.test(value)
    ? value
    : null;
}

export const extractRelease = ({ items }: { items: ParsedItem[] }) =>
  items
    .filter(isEvent)
    .map(({ payload }) => validRelease(payload.release))
    .find(Boolean) ?? null;
