import type { OtlpExportLogsServiceRequest } from "../protocol/otlp";
import type { SentryEvent } from "../protocol/sentry";
import { nanoToSeconds, toTags, unwrapValue } from "./otlp-convert";

const levelOf = (severity = 0) =>
  severity >= 21
    ? "fatal"
    : severity >= 17
      ? "error"
      : severity >= 13
        ? "warning"
        : severity >= 9 || severity === 0
          ? "info"
          : "debug";

export function convertOtlpLogs(
  request: OtlpExportLogsServiceRequest,
  now: string,
): SentryEvent[] {
  return (request.resourceLogs ?? []).flatMap((resource) =>
    (resource?.scopeLogs ?? []).flatMap((scope) =>
      (scope?.logRecords ?? []).flatMap((log) => {
        const body = unwrapValue(log?.body);
        const message = typeof body === "string" ? body : JSON.stringify(body);
        if (!message) return [];
        const tags = toTags(log.attributes, toTags(resource?.resource?.attributes));
        const seconds = nanoToSeconds(log.timeUnixNano ?? log.observedTimeUnixNano);
        return [
          {
            message,
            level: levelOf(log.severityNumber),
            timestamp: seconds ? new Date(seconds * 1000).toISOString() : now,
            tags: {
              ...tags,
              ...(tags["service.name"] && { service: tags["service.name"] }),
              ...(tags["host.name"] && { host: tags["host.name"] }),
            },
            ...(log.traceId && { trace_id: log.traceId }),
            ...(log.spanId && { span_id: log.spanId }),
          },
        ];
      }),
    ),
  );
}
