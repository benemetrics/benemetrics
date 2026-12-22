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
  const maxSpans = ingestLimits().maxOtlpSpans;
  const spans = resourceSpans
    .flatMap((resource) => resource.scopeSpans)
    .flatMap((scope) => scope.spans);
  if (spans.length > maxSpans)
    throw status(413, {
      error: `OTLP request carries more than ${maxSpans} spans`,
    });

  const receivedAt = new Date().toISOString();
  const envelopes = convertOtlpToEnvelopes(
    app.platform === "ai"
      ? withoutLlmContent({ resourceSpans }, app.aiConfig?.contentMode ?? "off")
      : { resourceSpans },
  );
  const calls =
    app.platform === "ai"
      ? mapLlmCalls(
          { resourceSpans },
          app.aiConfig ?? { contentMode: "off", redactions: [] },
          catalog.prices(),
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
    ...failureEvents({ resourceSpans }).map(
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
        ),
    ),
    ...envelopes.map((envelope) =>
      ingest(
        app,
        { header: JSON.parse(envelope.envelopeHeader), items: envelope.items },
        "envelope",
      ),
    ),
  ]);
  return { ids: envelopes.map((envelope) => envelope.id) };
}
