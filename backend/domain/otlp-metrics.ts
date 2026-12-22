import type {
  OtlpDataPoint,
  OtlpKeyValue,
  OtlpExportMetricsServiceRequest,
  OtlpMetric,
} from "../protocol/otlp";
import { toTags } from "./otlp-convert";
import { labelSet, maxSamples, reservedMetrics, type ParsedSample } from "./metrics-samples";

const isDelta = (temporality: number | string | undefined) =>
  temporality === 1 || temporality === "AGGREGATION_TEMPORALITY_DELTA";

function sampleOf(
  metric: string,
  value: number,
  point: OtlpDataPoint,
  instance: OtlpKeyValue[],
): ParsedSample[] {
  return reservedMetrics.includes(metric) || !Number.isFinite(value)
    ? []
    : [
        {
          metric,
          value,
          ...labelSet(
            Object.entries(toTags([...instance, ...(point.attributes ?? [])])),
          ),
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
  limit = maxSamples,
): ParsedSample[] | "delta" {
  const samples: ParsedSample[] = [];
  const metrics = (request.resourceMetrics ?? []).flatMap((resource) => {
    const instance = (resource?.resource?.attributes ?? []).filter(
      ({ key }) => key === "service.instance.id",
    );
    return (resource?.scopeMetrics ?? [])
      .flatMap((scope) => scope?.metrics ?? [])
      .map((metric): [OtlpMetric, OtlpKeyValue[]] => [metric, instance]);
  });
  for (const [metric, instance] of metrics) {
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
        ...sampleOf(name, point.asDouble ?? Number(point.asInt), point, instance),
      );
    for (const point of histogram?.dataPoints ?? [])
      samples.push(
        ...sampleOf(`${name}_sum`, Number(point.sum), point, instance),
        ...sampleOf(`${name}_count`, Number(point.count), point, instance),
      );
    if (samples.length >= limit) break;
  }
  return samples.slice(0, limit);
}
