import type { SentryEvent, SpanV2 } from "../protocol/sentry";
import type { EventItem, SpanItem } from "./envelope";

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

export function spansToTransaction(items: SpanV2[]): SentryEvent | undefined {
  const segment = items.find((span) => span.is_segment) ?? items[0];
  if (!segment) return undefined;
  const op = spanOp(segment);
  const measurements = measurementsOfSpan(segment);
  const children = items.filter((span) => !span.is_segment);
  return {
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
        ...(segment.parent_span_id && { parent_span_id: segment.parent_span_id }),
      },
    },
    ...(segment.start_timestamp &&
      segment.end_timestamp && {
        duration: segment.end_timestamp - segment.start_timestamp,
      }),
  };
}

export function convertSpanToTransaction(item: SpanItem): SpanItem | EventItem {
  const { version, items } = item.payload;
  const payload = version === 2 && items ? spansToTransaction(items) : undefined;
  return payload
    ? { header: { ...item.header, type: "transaction" }, payload }
    : item;
}
