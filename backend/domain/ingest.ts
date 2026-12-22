import { events, metrics, TOPICS } from "../nats";
import { createHash } from "node:crypto";
import type { MetricSample } from "clickhouse";
import { extractMetricSamples } from "./metrics-samples";
import type { BenemetricsEventMessage } from "../protocol/events";
import type { ItemHeader } from "../protocol/item-header";
import {
  extractEventId,
  extractRelease,
  usableEventId,
  type ParsedEnvelope,
  type ParsedItem,
} from "./envelope";
import { extractIssueDigests } from "./issue-digest";
import { symbolicateFrames } from "../source-maps";
import { offloadReplayItems } from "./replays";
import { observability } from "../observability";

interface SpanV2 {
  span_id?: string;
  parent_span_id?: string;
  trace_id?: string;
  name?: string;
  op?: string;
  status?: string;
  start_timestamp?: number;
  end_timestamp?: number;
  is_segment?: boolean;
  attributes?: Record<string, unknown>;
  measurements?: Record<string, unknown>;
}

const attributeValue = (attr: unknown) =>
  typeof attr === "object" && attr !== null
    ? (attr as { value?: unknown }).value
    : attr;

const attribute = (span: SpanV2, key: string) =>
  attributeValue(span.attributes?.[key]);

function measurementsOfSpan(span: SpanV2): Record<string, { value: unknown }> {
  return Object.fromEntries([
    ...Object.entries(span.attributes ?? {}).flatMap(([key, attr]) => {
      const value = attributeValue(attr);
      return key.startsWith("sentry.measurement.") && value !== undefined
        ? [[key.slice("sentry.measurement.".length), { value }]]
        : [];
    }),
    ...Object.entries(span.measurements ?? {})
      .filter(([, value]) => typeof value === "number")
      .map(([key, value]) => [key, { value }]),
  ]);
}

const spanOp = (span: SpanV2) => attribute(span, "sentry.op") || span.op;

export function convertSpanToTransaction(
  itemHeader: ItemHeader,
  payload: unknown,
): ParsedItem {
  const p = payload as { version?: unknown; items?: unknown } | null;
  if (p?.version !== 2 || !Array.isArray(p.items))
    return { header: itemHeader, payload };
  const spans = p.items.filter(
    (span): span is SpanV2 => span !== null && typeof span === "object",
  );
  const segment = spans.find((span) => span.is_segment) ?? spans[0];
  if (!segment) return { header: itemHeader, payload };
  const op = spanOp(segment);
  const measurements = measurementsOfSpan(segment);
  const children = spans.filter((span) => !span.is_segment);
  return {
    header: { ...itemHeader, type: "transaction" },
    payload: {
      transaction:
        segment.name || attribute(segment, "sentry.segment.name") || "unknown",
      event_id: segment.span_id || crypto.randomUUID(),
      trace_id: segment.trace_id,
      span_id: segment.span_id,
      start_timestamp: segment.start_timestamp,
      timestamp: segment.end_timestamp,
      op,
      status: segment.status,
      ...(Object.keys(measurements).length > 0 && { measurements }),
      ...(children.length > 0 && {
        spans: children.map((span) => ({
          span_id: span.span_id,
          parent_span_id: span.parent_span_id,
          name: span.name,
          op: spanOp(span),
          start_timestamp: span.start_timestamp,
          timestamp: span.end_timestamp,
          status: span.status,
        })),
      }),
      contexts: {
        trace: {
          trace_id: segment.trace_id,
          span_id: segment.span_id,
          op,
          status: segment.status,
          ...(segment.parent_span_id && {
            parent_span_id: segment.parent_span_id,
          }),
        },
      },
      ...(segment.start_timestamp &&
        segment.end_timestamp && {
          duration: segment.end_timestamp - segment.start_timestamp,
        }),
    },
  };
}

export async function sdkItems(
  app: { projectId: string; id: string; platform: string },
  parsed: ParsedEnvelope,
): Promise<ParsedEnvelope> {
  if (app.platform === "service" || app.platform === "ai")
    return {
      header: parsed.header,
      items: parsed.items.filter(
        (item) =>
          !["replay_event", "replay_recording"].includes(item.header.type),
      ),
    };
  for (const item of parsed.items) {
    if (item.header.type !== "event") continue;
    if (!item.payload || typeof item.payload !== "object") continue;
    await symbolicateFrames(
      app.id,
      item.payload as Record<string, unknown>,
    ).catch((e) => {
      console.error("[source-maps] symbolication failed:", e);
      observability.report(e);
    });
  }
  const eventId = extractEventId(parsed);
  return {
    header: { ...parsed.header, event_id: eventId },
    items: await offloadReplayItems(parsed.items, {
      projectId: app.projectId,
      appId: app.id,
      messageId: eventId,
    }),
  };
}

const isEvent = ({ header }: ParsedItem) =>
  header.type === "event" || header.type === "transaction";

export async function ingest(
  app: { projectId: string; id: string },
  parsed: ParsedEnvelope,
  type: BenemetricsEventMessage["type"],
): Promise<{ id: string }> {
  const items = parsed.items.map((item: ParsedItem): ParsedItem =>
    item.header.type === "span"
      ? convertSpanToTransaction(item.header, item.payload)
      : item,
  );
  const eventId = extractEventId({ header: parsed.header, items });
  const later = items.filter(isEvent).slice(1);
  const groups = [
    items.filter((item) => !later.includes(item)),
    ...later.map((item) => [item]),
  ];
  const outgoing: { message: BenemetricsEventMessage; samples: MetricSample[] }[] = [];
  for (const [index, original] of groups.entries()) {
    const itemId = (original[0]?.payload as Record<string, unknown> | null)?.event_id;
    const id = index === 0
      ? eventId
      : usableEventId(itemId)
        ? itemId
        : createHash("sha256").update(JSON.stringify(["envelope-event", eventId, index])).digest("hex");
    const group = original.map((item) => {
      const payload = item.payload as Record<string, unknown>;
      return isEvent(item) &&
        payload && typeof payload === "object" && !Array.isArray(payload) &&
        !usableEventId(payload.event_id)
        ? { ...item, payload: { ...payload, event_id: id } }
        : item;
    });
    const header = index === 0 ? parsed.header : { ...parsed.header, event_id: id };
    const message: BenemetricsEventMessage = {
      id,
      projectId: app.projectId,
      appId: app.id,
      envelopeHeader: JSON.stringify(header),
      envelopeItems: JSON.stringify(group),
      issueEvents: JSON.stringify(
        extractIssueDigests(group).filter(
          (digest) => type !== "log" || ["warning", "error", "fatal"].includes(digest.level),
        ),
      ),
      release: extractRelease({ items: group }) ?? "",
      receivedAt: new Date().toISOString(),
      type,
    };
    outgoing.push({
      message,
      samples: extractMetricSamples({
        projectId: app.projectId,
        appId: app.id,
        eventId: id,
        items: group,
        receivedAt: message.receivedAt,
      }),
    });
  }
  await Promise.all(
    outgoing.flatMap(({ message, samples }) => [
      events.push(`${TOPICS.EVENTS}.${app.projectId}.${app.id}`, message),
      events.push(`${TOPICS.LIVE}.events.${app.id}`, {
        id: message.id,
        receivedAt: message.receivedAt,
        envelopeItems: message.envelopeItems,
      }),
      ...(samples.length ? [metrics.push(TOPICS.METRICS, samples)] : []),
    ]),
  );
  return { id: eventId };
}
