import { status } from "elysia";
import type { AiConfig } from "shared/apps";
import { otlpTraces, type OtlpExportTraceServiceRequest } from "../protocol/otlp";
import { valid } from "../protocol/valid";
import { ingestLimits } from "../ingest-limits";
import { eventEnvelope } from "./envelope";
import { ingest } from "./ingest";
import { metrics } from "../nats";
import { TOPICS } from "../topics";
import { catalog } from "../models-dev";
import {
  failureEvents,
  llmMetricSamples,
  mapLlmCalls,
  withoutLlmContent,
} from "./llm-spans";
import { convertOtlpToEnvelopes } from "./otlp-convert";
import { decodeTraceRequest } from "../protocol/otlp-proto";

const tooManySpans = () =>
  status(413, {
    error: `OTLP request carries more than ${ingestLimits().maxOtlpSpans} spans`,
  });

export function decodeOtlpTraces(bytes: Uint8Array) {
  let request: OtlpExportTraceServiceRequest;
  try {
    request = decodeTraceRequest(bytes, ingestLimits().maxOtlpSpans);
  } catch (error) {
    throw error instanceof RangeError && error.message === "Too many spans"
      ? tooManySpans()
      : status(400, { error: "Invalid OTLP traces payload" });
  }
  return valid<OtlpExportTraceServiceRequest>(otlpTraces, request, "OTLP traces payload");
}

export async function ingestOtlpTraces(
  app: {
    projectId: string;
    id: string;
    platform: string;
    aiConfig: AiConfig | null;
  },
  request: OtlpExportTraceServiceRequest,
) {
  if (
    request.resourceSpans
      .flatMap((resource) => resource.scopeSpans ?? [])
      .reduce((total, scope) => total + (scope.spans?.length ?? 0), 0) >
    ingestLimits().maxOtlpSpans
  )
    throw tooManySpans();

  const receivedAt = new Date().toISOString();
  const envelopes = convertOtlpToEnvelopes(
    app.platform === "ai"
      ? withoutLlmContent(request, app.aiConfig?.contentMode ?? "off")
      : request,
  );
  const calls =
    app.platform === "ai"
      ? mapLlmCalls(
          request,
          app.aiConfig ?? { contentMode: "off", redactions: [] },
          catalog.prices(),
        )
      : [];
  const failures = failureEvents(request);
  const context = { projectId: app.projectId, appId: app.id, receivedAt };
  await Promise.all([
    ...(calls.length
      ? [
          metrics.push(
            TOPICS.LLM_CALLS,
            calls.map((call) => ({ ...call, ...context })),
          ),
          metrics.push(TOPICS.METRICS, llmMetricSamples(calls, context)),
        ]
      : []),
    ...failures.map((event) => ingest(app, eventEnvelope(event), "envelope")),
    ...envelopes.map((envelope) => ingest(app, envelope, "envelope")),
  ]);
  return { ids: envelopes.map(({ header }) => header.event_id) };
}
