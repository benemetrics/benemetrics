import { status } from "elysia";
import type { OtlpExportTraceServiceRequest } from "../protocol/otlp";
import { ingestLimits } from "../ingest-limits";
import { dispatchIngestedEvent } from "./ingest";
import { convertOtlpToEnvelopes } from "./otlp-convert";

export async function ingestOtlpTraces(
  app: { projectId: string; id: string },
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
  const envelopes = convertOtlpToEnvelopes({ resourceSpans });
  await Promise.all(
    envelopes.map((envelope) =>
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
  );
  return { ids: envelopes.map((envelope) => envelope.id) };
}
