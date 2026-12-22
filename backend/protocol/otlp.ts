import { scope } from "arktype";

// OTLP/JSON payloads, checked once where a JSON body enters (the protobuf and
// gRPC decoders build the same shapes). The schemas declare the fields
// ingestion reads; other keys are ignored.

const otlp = scope({
  anyValue: {
    "stringValue?": "string",
    "intValue?": "string | number",
    "doubleValue?": "number",
    "boolValue?": "boolean",
    "arrayValue?": { "values?": "anyValue[]" },
    "kvlistValue?": { "values?": "keyValue[]" },
  },
  keyValue: { "key?": "string", "value?": "anyValue" },
  resource: { "attributes?": "keyValue[]" },
  scope: { "name?": "string", "version?": "string" },
  spanEvent: {
    "name?": "string",
    "timeUnixNano?": "string | number",
    "attributes?": "keyValue[]",
  },
  span: {
    "traceId?": "string",
    "spanId?": "string",
    "parentSpanId?": "string",
    "name?": "string",
    "kind?": "number",
    "startTimeUnixNano?": "string | number",
    "endTimeUnixNano?": "string | number",
    "attributes?": "keyValue[]",
    "events?": "spanEvent[]",
    "status?": { "code?": "number", "message?": "string" },
  },
  dataPoint: {
    "attributes?": "keyValue[]",
    "asInt?": "string | number",
    "asDouble?": "number",
    "count?": "string | number",
    "sum?": "number",
  },
  aggregation: {
    "dataPoints?": "dataPoint[]",
    "aggregationTemporality?": "number | string",
  },
  metric: {
    "name?": "string",
    "gauge?": { "dataPoints?": "dataPoint[]" },
    "sum?": "aggregation",
    "histogram?": "aggregation",
    "exponentialHistogram?": "aggregation",
    "summary?": { "dataPoints?": "dataPoint[]" },
  },
  logRecord: {
    "timeUnixNano?": "string | number",
    "observedTimeUnixNano?": "string | number",
    "severityNumber?": "number",
    "body?": "anyValue",
    "attributes?": "keyValue[]",
    "traceId?": "string",
    "spanId?": "string",
  },
  scopeSpans: { "scope?": "scope", "spans?": "span[]" },
  resourceSpans: { "resource?": "resource", "scopeSpans?": "scopeSpans[]" },
  scopeMetrics: { "scope?": "scope", "metrics?": "metric[]" },
  resourceMetrics: { "resource?": "resource", "scopeMetrics?": "scopeMetrics[]" },
  scopeLogs: { "scope?": "scope", "logRecords?": "logRecord[]" },
  resourceLogs: { "resource?": "resource", "scopeLogs?": "scopeLogs[]" },
  traces: { resourceSpans: "resourceSpans[]" },
  metrics: { resourceMetrics: "resourceMetrics[]" },
  logs: { resourceLogs: "resourceLogs[]" },
}).export();

export const otlpTraces = otlp.traces;
export const otlpMetrics = otlp.metrics;
export const otlpLogs = otlp.logs;

export type OtlpAnyValue = typeof otlp.anyValue.infer;
export type OtlpKeyValue = typeof otlp.keyValue.infer;
export type OtlpResource = typeof otlp.resource.infer;
export type OtlpInstrumentationScope = typeof otlp.scope.infer;
export type OtlpSpanEvent = typeof otlp.spanEvent.infer;
export type OtlpSpan = typeof otlp.span.infer;
export type OtlpScopeSpans = typeof otlp.scopeSpans.infer;
export type OtlpResourceSpans = typeof otlp.resourceSpans.infer;
export type OtlpDataPoint = typeof otlp.dataPoint.infer;
export type OtlpMetric = typeof otlp.metric.infer;
export type OtlpLogRecord = typeof otlp.logRecord.infer;
export type OtlpExportTraceServiceRequest = typeof otlp.traces.infer;
export type OtlpExportMetricsServiceRequest = typeof otlp.metrics.infer;
export type OtlpExportLogsServiceRequest = typeof otlp.logs.infer;
