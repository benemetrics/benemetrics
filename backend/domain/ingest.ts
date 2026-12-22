import { events, metrics, TOPICS } from "../nats";
import { createHash } from "node:crypto";
import type { MetricSample } from "clickhouse";
import { extractMetricSamples } from "./metrics-samples";
import type { BenemetricsEventMessage } from "../protocol/events";
import type { SpanV2 } from "../protocol/sentry";
import {
  extractEventId,
  extractRelease,
  isErrorEvent,
  isEvent,
  isSpan,
  usableEventId,
  type EventItem,
  type ParsedEnvelope,
  type SpanItem,
} from "./envelope";
import { extractIssueDigests } from "./issue-digest";
import { symbolicateFrames } from "../source-maps";
import { offloadReplayItems } from "./replays";
import { observability } from "../observability";

const attributeValue = (attr: unknown) =>
  typeof attr === "object" && attr !== null
    ? (attr as { value?: unknown }).value
    : attr;

const attribute = (span: SpanV2, key: string) => {
  const value = attributeValue(span.attributes?.[key]);
  return typeof value === "string" ? value : undefined;
};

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

export function convertSpanToTransaction(item: SpanItem): SpanItem | EventItem {
  const { version, items } = item.payload;
  if (version !== 2 || !items) return item;
  const segment = items.find((span) => span.is_segment) ?? items[0];
  if (!segment) return item;
  const op = spanOp(segment);
  const measurements = measurementsOfSpan(segment);
  const children = items.filter((span) => !span.is_segment);
  return {
    header: { ...item.header, type: "transaction" },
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
  for (const { payload } of parsed.items.filter(isErrorEvent))
    await symbolicateFrames(app.id, payload).catch((e) => {
      console.error("[source-maps] symbolication failed:", e);
      observability.report(e);
    });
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

export async function ingest(
  app: { projectId: string; id: string },
  parsed: ParsedEnvelope,
  type: BenemetricsEventMessage["type"],
): Promise<{ id: string }> {
  const items = parsed.items.map((item) =>
    isSpan(item) ? convertSpanToTransaction(item) : item,
  );
  const eventId = extractEventId({ header: parsed.header, items });
  const later = items.filter(isEvent).slice(1);
  const groups = [
    { id: eventId, items: items.filter((item) => !later.includes(item as EventItem)) },
    ...later.map((item, index) => ({
      id: usableEventId(item.payload.event_id)
        ? item.payload.event_id
        : createHash("sha256")
            .update(JSON.stringify(["envelope-event", eventId, index + 1]))
            .digest("hex"),
      items: [item],
    })),
  ];
  const outgoing: { message: BenemetricsEventMessage; samples: MetricSample[] }[] = [];
  for (const [index, { id, items: original }] of groups.entries()) {
    const group = original.map((item) =>
      isEvent(item) && !usableEventId(item.payload.event_id)
        ? { ...item, payload: { ...item.payload, event_id: id } }
        : item,
    );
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
