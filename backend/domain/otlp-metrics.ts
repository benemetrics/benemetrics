import type {
  OtlpDataPoint,
  OtlpExportMetricsServiceRequest,
  OtlpMetric,
} from "../protocol/otlp";
import { toTags } from "./otlp-convert";
import { labelSet, reservedMetrics, type ParsedSample } from "./metrics-samples";

const isDelta = (temporality: number | string | undefined) =>
  temporality === 1 || temporality === "AGGREGATION_TEMPORALITY_DELTA";

function sampleOf(
  metric: string,
  value: number,
  point: OtlpDataPoint,
): ParsedSample[] {
  return reservedMetrics.includes(metric) || !Number.isFinite(value)
    ? []
    : [
        {
          metric,
          value,
          ...labelSet(Object.entries(toTags(point.attributes))),
        },
      ];
}

/**
 * The samples of an OTLP/JSON metrics export, or "delta" when it carries a
 * delta sum or histogram. A histogram becomes its `_sum` and `_count`; its
 * buckets are dropped, as with Prometheus.
 */
export function convertOtlpMetrics(
  request: OtlpExportMetricsServiceRequest,
  limit = 1000,
): ParsedSample[] | "delta" {
  const samples: ParsedSample[] = [];
  const metrics: OtlpMetric[] = (request.resourceMetrics ?? []).flatMap(
    (resource) =>
      (resource?.scopeMetrics ?? []).flatMap((scope) => scope?.metrics ?? []),
  );
  for (const metric of metrics) {
    const name = metric?.name;
    if (!name) continue;
    const histogram =
      metric.histogram ?? metric.exponentialHistogram ?? metric.summary;
    if (
      isDelta(
        (metric.sum ?? metric.histogram ?? metric.exponentialHistogram)
          ?.aggregationTemporality,
      )
    )
      return "delta";
    for (const point of (metric.gauge ?? metric.sum)?.dataPoints ?? [])
      samples.push(
        ...sampleOf(name, point.asDouble ?? Number(point.asInt), point),
      );
    for (const point of histogram?.dataPoints ?? [])
      samples.push(
        ...sampleOf(`${name}_sum`, Number(point.sum), point),
        ...sampleOf(`${name}_count`, Number(point.count), point),
      );
    if (samples.length >= limit) break;
  }
  return samples.slice(0, limit);
}
