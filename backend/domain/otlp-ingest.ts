import { status } from "elysia";
import type { AiConfig } from "shared/apps";
import type { OtlpExportTraceServiceRequest } from "../protocol/otlp";
import { ingestLimits } from "../ingest-limits";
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
  try {
    return decodeTraceRequest(bytes, ingestLimits().maxOtlpSpans);
  } catch (error) {
    throw error instanceof RangeError && error.message === "Too many spans"
      ? tooManySpans()
      : status(400, { error: "Invalid OTLP traces payload" });
  }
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
  const list = <T>(value: T[] | undefined) =>
    (Array.isArray(value) ? value : []).filter(Boolean);
  if (
    list(request.resourceSpans)
      .flatMap((resource) => list(resource.scopeSpans))
      .reduce((total, scope) => total + list(scope.spans).length, 0) >
    ingestLimits().maxOtlpSpans
  )
    throw tooManySpans();
  const resourceSpans = list(request.resourceSpans).map((resource) => ({
    ...resource,
    resource: {
      ...resource.resource,
      attributes: list(resource.resource?.attributes),
    },
    scopeSpans: list(resource.scopeSpans).map((scope) => ({
      ...scope,
      spans: list(scope.spans).map((span) => ({
        ...span,
        attributes: list(span.attributes),
        events: list(span.events).map((event) => ({
          ...event,
          attributes: list(event.attributes),
        })),
      })),
    })),
  }));

  const receivedAt = new Date().toISOString();
  let envelopes: ReturnType<typeof convertOtlpToEnvelopes>;
  let calls: ReturnType<typeof mapLlmCalls> = [];
  let failures: ReturnType<typeof failureEvents>;
  try {
    envelopes = convertOtlpToEnvelopes(
      app.platform === "ai"
        ? withoutLlmContent({ resourceSpans }, app.aiConfig?.contentMode ?? "off")
        : { resourceSpans },
    );
    if (app.platform === "ai")
      calls = mapLlmCalls(
        { resourceSpans },
        app.aiConfig ?? { contentMode: "off", redactions: [] },
        catalog.prices(),
      );
    failures = failureEvents({ resourceSpans });
  } catch (error) {
    if (error instanceof RangeError)
      throw status(400, { error: "OTLP payload is nested too deeply" });
    throw error;
  }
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
    ...failures.map(
      (event) =>
        ingest(
          app,
          {
            header: {
              event_id: event.event_id as string,
              sent_at: receivedAt,
            },
            items: [
              {
                header: { type: "event", content_type: "application/json" },
                payload: event,
              },
            ],
          },
          "envelope",
        ),
    ),
    ...envelopes.map((envelope) => ingest(app, envelope, "envelope")),
  ]);
  return { ids: envelopes.map(({ header }) => header.event_id) };
}
