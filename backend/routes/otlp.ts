import { Elysia, status } from "elysia";
import { dispatchIngestedEvent, resolveAuthorizedApp } from "../domain/ingest";
import { ingestLimits, readIngestBody } from "../ingest-limits";
import { convertOtlpToEnvelopes } from "../domain/otlp-convert";
import type { OtlpExportTraceServiceRequest } from "../protocol/otlp";

export const otlpRoutes = new Elysia().post(
  "/:projectId/otlp/v1/traces",
  async ({ request }) => {
    const app = await resolveAuthorizedApp(request);
    const raw = await readIngestBody(request, {
      maxBytes: ingestLimits().maxOtlpBytes,
      growsWhenLarge: false,
    });

    let parsed: OtlpExportTraceServiceRequest;
    try {
      parsed = JSON.parse(raw) as OtlpExportTraceServiceRequest;
    } catch {
      return status(400, { error: "Invalid OTLP traces payload" });
    }
    if (!parsed || !Array.isArray(parsed.resourceSpans)) {
      return status(400, { error: "Invalid OTLP traces payload" });
    }

    const maxSpans = ingestLimits().maxOtlpSpans;
    if (
      parsed.resourceSpans
        .flatMap((resourceSpan) =>
          Array.isArray(resourceSpan?.scopeSpans)
            ? resourceSpan.scopeSpans
            : [],
        )
        .reduce(
          (sum, scope) =>
            sum + (Array.isArray(scope?.spans) ? scope.spans.length : 0),
          0,
        ) > maxSpans
    )
      throw status(413, {
        error: `OTLP request carries more than ${maxSpans} spans`,
      });

    const envelopes = convertOtlpToEnvelopes({
      resourceSpans: parsed.resourceSpans,
    });
    const receivedAt = new Date().toISOString();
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
  },
  {
    parse: "none",
  },
);
