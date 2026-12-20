interface OtlpAnyValue {
  stringValue?: string;
  intValue?: string;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values?: OtlpAnyValue[] };
  kvlistValue?: { values?: Array<{ key?: string; value?: OtlpAnyValue }> };
}

interface OtlpKeyValue {
  key?: string;
  value?: OtlpAnyValue;
}

interface OtlpResource {
  attributes?: OtlpKeyValue[];
}

interface OtlpInstrumentationScope {
  name?: string;
  version?: string;
}

interface OtlpSpanEvent {
  name?: string;
  timeUnixNano?: string | number;
  attributes?: OtlpKeyValue[];
}

interface OtlpSpan {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  kind?: number;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  attributes?: OtlpKeyValue[];
  events?: OtlpSpanEvent[];
  status?: { code?: number; message?: string };
}

interface OtlpScopeSpans {
  scope?: OtlpInstrumentationScope;
  spans?: OtlpSpan[];
}

interface OtlpResourceSpans {
  resource?: OtlpResource;
  scopeSpans?: OtlpScopeSpans[];
}

interface OtlpExportTraceServiceRequest {
  resourceSpans?: OtlpResourceSpans[];
}

interface OtlpDataPoint {
  attributes?: OtlpKeyValue[];
  asInt?: string;
  asDouble?: number;
  count?: string | number;
  sum?: number;
}

interface OtlpMetric {
  name?: string;
  gauge?: { dataPoints?: OtlpDataPoint[] };
  sum?: { dataPoints?: OtlpDataPoint[]; aggregationTemporality?: number | string };
  histogram?: { dataPoints?: OtlpDataPoint[]; aggregationTemporality?: number | string };
  exponentialHistogram?: { dataPoints?: OtlpDataPoint[]; aggregationTemporality?: number | string };
  summary?: { dataPoints?: OtlpDataPoint[] };
}

interface OtlpExportMetricsServiceRequest {
  resourceMetrics?: Array<{
    resource?: OtlpResource;
    scopeMetrics?: Array<{ scope?: OtlpInstrumentationScope; metrics?: OtlpMetric[] }>;
  }>;
}

interface OtlpLogRecord {
  timeUnixNano?: string | number;
  observedTimeUnixNano?: string | number;
  severityNumber?: number;
  body?: OtlpAnyValue;
  attributes?: OtlpKeyValue[];
  traceId?: string;
  spanId?: string;
}

interface OtlpExportLogsServiceRequest {
  resourceLogs?: Array<{
    resource?: OtlpResource;
    scopeLogs?: Array<{ scope?: OtlpInstrumentationScope; logRecords?: OtlpLogRecord[] }>;
  }>;
}

export type {
  OtlpLogRecord,
  OtlpExportLogsServiceRequest,
  OtlpDataPoint,
  OtlpMetric,
  OtlpExportMetricsServiceRequest,
  OtlpAnyValue,
  OtlpKeyValue,
  OtlpResource,
  OtlpInstrumentationScope,
  OtlpSpan,
  OtlpSpanEvent,
  OtlpScopeSpans,
  OtlpResourceSpans,
  OtlpExportTraceServiceRequest,
};
