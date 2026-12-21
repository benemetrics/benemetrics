import type {
  OtlpAnyValue,
  OtlpKeyValue,
  OtlpSpan,
  OtlpExportTraceServiceRequest,
} from "../protocol/otlp";
import type { ItemHeader } from "../protocol/item-header";
import { usableEventId } from "./envelope";

interface FlattenedSpan {
  span: OtlpSpan;
  tags: Record<string, string>;
}

interface OtlpEnvelope {
  id: string;
  envelopeHeader: string;
  envelopeItems: string;
  items: Array<{ header: ItemHeader; payload: unknown }>;
}

function randomHex(length: number): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, length);
}

export function nanoToSeconds(nano: string | number | undefined): number | undefined {
  if (nano === undefined || nano === null) return undefined;
  const str = String(nano);
  if (!/^\d+$/.test(str)) {
    const parsed = Number(nano);
    return Number.isFinite(parsed) ? parsed / 1e9 : undefined;
  }
  if (str.length <= 9) return Number(str) / 1e9;
  return Number(`${str.slice(0, str.length - 9)}.${str.slice(str.length - 9)}`);
}

export function unwrapValue(value: OtlpAnyValue | undefined): unknown {
  if (!value) return undefined;
  if ("stringValue" in value) return value.stringValue;
  if ("intValue" in value) return Number(value.intValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("boolValue" in value) return value.boolValue;
  if ("arrayValue" in value)
    return (value.arrayValue?.values ?? []).map(unwrapValue);
  if ("kvlistValue" in value) {
    const out: Record<string, unknown> = {};
    for (const entry of value.kvlistValue?.values ?? []) {
      if (entry.key) out[entry.key] = unwrapValue(entry.value);
    }
    return out;
  }
  return undefined;
}

export function toTags(
  attributes: OtlpKeyValue[] | undefined,
  out: Record<string, string> = {},
): Record<string, string> {
  for (const attribute of attributes ?? []) {
    if (!attribute.key || attribute.key.startsWith("sentry.measurement."))
      continue;
    const value = unwrapValue(attribute.value);
    if (value === undefined || value === null) continue;
    out[attribute.key] =
      typeof value === "string" ? value : JSON.stringify(value);
  }
  return out;
}

function toMeasurements(
  attributes: OtlpKeyValue[] | undefined,
): Record<string, { value: number }> {
  const measurements: Record<string, { value: number }> = {};
  for (const attribute of attributes ?? []) {
    if (!attribute.key?.startsWith("sentry.measurement.")) continue;
    const value = unwrapValue(attribute.value);
    if (typeof value === "number" && Number.isFinite(value)) {
      measurements[attribute.key.replace("sentry.measurement.", "")] = {
        value,
      };
    }
  }
  return measurements;
}

function spanKindToOp(kind: number | undefined): string {
  return (
    ["internal", "internal", "server", "client", "producer", "consumer"][
      kind ?? 0
    ] ?? "internal"
  );
}

function spanStatus(status: OtlpSpan["status"]): string {
  return ["unknown", "ok", "error"][status?.code ?? 0] ?? "unknown";
}

function buildTransaction(
  span: OtlpSpan,
  tags: Record<string, string>,
): Record<string, unknown> {
  const traceId = span.traceId || randomHex(32);
  const spanId = usableEventId(span.spanId) ? span.spanId : randomHex(16);
  const startTimestamp =
    nanoToSeconds(span.startTimeUnixNano) ?? Date.now() / 1000;
  const endTimestamp = nanoToSeconds(span.endTimeUnixNano) ?? startTimestamp;
  const status = spanStatus(span.status);
  const op = spanKindToOp(span.kind);

  return {
    transaction: span.name || "unknown",
    event_id: spanId,
    trace_id: traceId,
    span_id: spanId,
    start_timestamp: startTimestamp,
    timestamp: endTimestamp,
    duration: endTimestamp - startTimestamp,
    op,
    status,
    ...(tags["service.version"] && { release: tags["service.version"] }),
    ...((tags["deployment.environment.name"] ??
      tags["deployment.environment"]) && {
      environment:
        tags["deployment.environment.name"] ?? tags["deployment.environment"],
    }),
    contexts: {
      trace: {
        trace_id: traceId,
        span_id: spanId,
        op,
        status,
        ...(span.parentSpanId ? { parent_span_id: span.parentSpanId } : {}),
      },
    },
    measurements: toMeasurements(span.attributes),
    tags: { ...tags, ...toTags(span.attributes) },
  };
}

export function convertOtlpToEnvelopes(
  request: Required<OtlpExportTraceServiceRequest>,
): OtlpEnvelope[] {
  const flattened: FlattenedSpan[] = [];
  for (const resourceSpans of request.resourceSpans) {
    const tags = toTags(resourceSpans?.resource?.attributes);
    for (const scopeSpans of resourceSpans?.scopeSpans ?? []) {
      for (const span of scopeSpans?.spans ?? []) {
        flattened.push({ span, tags });
      }
    }
  }
  if (flattened.length === 0) return [];

  const byTrace = new Map<string, FlattenedSpan[]>();
  for (const item of flattened) {
    const traceId = item.span.traceId || randomHex(32);
    const group = byTrace.get(traceId);
    if (group) group.push(item);
    else byTrace.set(traceId, [item]);
  }

  const envelopes: OtlpEnvelope[] = [];
  for (const items of byTrace.values()) {
    const first = items[0];
    if (!first) continue;
    const spanIds = new Set(
      items
        .map((item) => item.span.spanId)
        .filter((id): id is string => Boolean(id)),
    );
    const segment =
      items.find(
        (item) =>
          !item.span.parentSpanId || !spanIds.has(item.span.parentSpanId),
      ) ?? first;

    const transaction = buildTransaction(segment.span, segment.tags);
    transaction.spans = items
      .filter((item) => item !== segment)
      .map(({ span }) => {
        const startTimestamp =
          nanoToSeconds(span.startTimeUnixNano) ?? Date.now() / 1000;
        return {
          span_id: span.spanId || randomHex(16),
          ...(span.parentSpanId ? { parent_span_id: span.parentSpanId } : {}),
          name: span.name || "unknown",
          op: spanKindToOp(span.kind),
          start_timestamp: startTimestamp,
          timestamp: nanoToSeconds(span.endTimeUnixNano) ?? startTimestamp,
          status: spanStatus(span.status),
        };
      });

    const eventId = transaction.event_id as string;
    const itemHeader: ItemHeader = {
      type: "transaction",
      content_type: "application/json",
      length: new TextEncoder().encode(JSON.stringify(transaction)).byteLength,
    };

    envelopes.push({
      id: eventId,
      envelopeHeader: JSON.stringify({
        event_id: eventId,
        sent_at: new Date().toISOString(),
        sdk: { name: "otlp-json", version: "1.0" },
      }),
      envelopeItems: JSON.stringify([
        { header: itemHeader, payload: transaction },
      ]),
      items: [{ header: itemHeader, payload: transaction }],
    });
  }
  return envelopes;
}
