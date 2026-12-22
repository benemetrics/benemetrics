import type {
  OtlpAnyValue,
  OtlpKeyValue,
  OtlpSpan,
  OtlpExportTraceServiceRequest,
} from "../protocol/otlp";
import type { SentryEvent } from "../protocol/sentry";
import { usableEventId, type ParsedEnvelope } from "./envelope";

function randomHex(length: number): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, length);
}

export const nanoToSeconds = (nano: string | number | undefined) => {
  const seconds = Number(nano) / 1e9;
  return Number.isFinite(seconds) ? seconds : undefined;
};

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
): SentryEvent {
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
): ParsedEnvelope[] {
  const flattened = request.resourceSpans.flatMap((resourceSpans) => {
    const tags = toTags(resourceSpans?.resource?.attributes);
    return (resourceSpans?.scopeSpans ?? []).flatMap((scopeSpans) =>
      (scopeSpans?.spans ?? []).map((span) => ({ span, tags })),
    );
  });

  const envelopes: ParsedEnvelope[] = [];
  for (const items of Map.groupBy(
    flattened,
    ({ span }) => span.traceId || randomHex(32),
  ).values()) {
    const spanIds = new Set(
      items
        .map((item) => item.span.spanId)
        .filter((id): id is string => Boolean(id)),
    );
    const segment =
      items.find(
        (item) =>
          !item.span.parentSpanId || !spanIds.has(item.span.parentSpanId),
      ) ?? items[0]!;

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

    envelopes.push({
      header: {
        event_id: transaction.event_id as string,
        sent_at: new Date().toISOString(),
        sdk: { name: "otlp-json", version: "1.0" },
      },
      items: [
        {
          header: { type: "transaction", content_type: "application/json" },
          payload: transaction,
        },
      ],
    });
  }
  return envelopes;
}
