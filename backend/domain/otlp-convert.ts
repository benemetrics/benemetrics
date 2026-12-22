import type {
  OtlpAnyValue,
  OtlpKeyValue,
  OtlpSpan,
  OtlpExportTraceServiceRequest,
} from "../protocol/otlp";
import type { SpanV2 } from "../protocol/sentry";
import { eventEnvelope, type ParsedEnvelope } from "./envelope";
import { spansToTransaction } from "./span-transaction";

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
  if ("doubleValue" in value) return Number(value.doubleValue);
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

function spanKindToOp(kind: number | undefined): string {
  return (
    ["internal", "internal", "server", "client", "producer", "consumer"][
      kind ?? 0
    ] ?? "internal"
  );
}

export function spanStatus(status: OtlpSpan["status"]): string {
  return ["unknown", "ok", "error"][status?.code ?? 0] ?? "unknown";
}

const spanV2 = (span: OtlpSpan, traceId: string, isSegment: boolean): SpanV2 => {
  const start = nanoToSeconds(span.startTimeUnixNano) ?? Date.now() / 1000;
  return {
    span_id: span.spanId || randomHex(16),
    parent_span_id: span.parentSpanId || undefined,
    trace_id: traceId,
    name: span.name || "unknown",
    op: spanKindToOp(span.kind),
    status: spanStatus(span.status),
    start_timestamp: start,
    end_timestamp: nanoToSeconds(span.endTimeUnixNano) ?? start,
    is_segment: isSegment,
    attributes: Object.fromEntries(
      (span.attributes ?? []).flatMap(({ key, value }) =>
        key ? [[key, { value: unwrapValue(value) }]] : [],
      ),
    ),
  };
};

export function convertOtlpToEnvelopes(
  request: OtlpExportTraceServiceRequest,
): ParsedEnvelope[] {
  const flattened = request.resourceSpans.flatMap((resourceSpans) => {
    const tags = toTags(resourceSpans.resource?.attributes);
    return (resourceSpans.scopeSpans ?? []).flatMap((scopeSpans) =>
      (scopeSpans.spans ?? []).map((span) => ({ span, tags })),
    );
  });

  return [
    ...Map.groupBy(
      flattened,
      ({ span }) => span.traceId || randomHex(32),
    ).entries(),
  ].map(([traceId, items]) => {
    const spanIds = new Set(items.map(({ span }) => span.spanId));
    const segment =
      items.find(
        ({ span }) => !span.parentSpanId || !spanIds.has(span.parentSpanId),
      ) ?? items[0]!;
    const transaction = spansToTransaction(
      items.map(({ span }) => spanV2(span, traceId, span === segment.span)),
    )!;
    const tags = { ...segment.tags, ...toTags(segment.span.attributes) };
    const environment =
      segment.tags["deployment.environment.name"] ??
      segment.tags["deployment.environment"];
    return eventEnvelope(
      {
        ...transaction,
        ...(segment.tags["service.version"] && {
          release: segment.tags["service.version"],
        }),
        ...(environment && { environment }),
        tags,
      },
      "transaction",
      { name: "otlp-json", version: "1.0" },
    );
  });
}
