import { status } from "elysia";
import type { AiConfig } from "shared/apps";
import type { OtlpExportTraceServiceRequest } from "../protocol/otlp";
import { ingestLimits } from "../ingest-limits";
import { dispatchIngestedEvent, ingest } from "./ingest";
import { metrics } from "../nats";
import { TOPICS } from "../topics";
import { catalog } from "../models-dev";
import {
  failureEvent,
  llmMetricSamples,
  mapLlmCalls,
  withoutLlmContent,
} from "./llm-spans";
import { convertOtlpToEnvelopes } from "./otlp-convert";

export async function ingestOtlpTraces(
  app: {
    projectId: string;
    id: string;
    platform: string;
    aiConfig: AiConfig | null;
  },
  request: OtlpExportTraceServiceRequest,
) {
  const resourceSpans = request.resourceSpans ?? [];
  const maxSpans = ingestLimits().maxOtlpSpans;
  const spans = resourceSpans
    .flatMap((resource) =>
      Array.isArray(resource?.scopeSpans) ? resource.scopeSpans : [],
    )
    .flatMap((scope) => (Array.isArray(scope?.spans) ? scope.spans : []));
  if (spans.length > maxSpans)
    throw status(413, {
      error: `OTLP request carries more than ${maxSpans} spans`,
    });

  const receivedAt = new Date().toISOString();
  const envelopes = convertOtlpToEnvelopes(
    app.platform === "ai"
      ? withoutLlmContent({ resourceSpans })
      : { resourceSpans },
  );
  const calls =
    app.platform === "ai"
      ? mapLlmCalls(
          { resourceSpans },
          app.aiConfig ?? { contentMode: "off", redactions: [] },
          await catalog.prices(),
        )
      : [];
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
    ...calls
      .filter((call) => call.status === "error" && call.kind !== "agent")
      .map((call) => {
        const event = failureEvent(call);
        return ingest(
          app,
          {
            header: {
              event_id: event.event_id as string,
              sent_at: receivedAt,
            },
            items: [
              {
                header: {
                  type: "event",
                  content_type: "application/json",
                  length: JSON.stringify(event).length,
                },
                payload: event,
              },
            ],
          },
          "envelope",
        );
      }),
    ...envelopes.map((envelope) =>
      dispatchIngestedEvent(app, {
        id: envelope.id,
        projectId: app.projectId,
        appId: app.id,
        envelopeHeader: envelope.envelopeHeader,
        envelopeItems: envelope.envelopeItems,
        receivedAt,
        type: "envelope",
      }),
    ),
  ]);
  return { ids: envelopes.map((envelope) => envelope.id) };
}
