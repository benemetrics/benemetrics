import { Elysia, status } from "elysia";
import {
  assertItemCount,
  readIngestBody,
  ingestLimits,
} from "../ingest-limits";
import { authorizedApp } from "../auth";
import { dispatchIngestedEvent, ingest } from "../domain/ingest";
import { convertOtlpToEnvelopes } from "../domain/otlp-convert";
import type { OtlpExportTraceServiceRequest } from "../protocol/otlp";
import { parseEnvelope, usableEventId } from "../domain/envelope";
import { mapRecord } from "shared/log-pipeline";

export const ingestionRoutes = new Elysia()
  .resolve(authorizedApp)
  .post(
    "/:projectId/envelope/",
    async ({ app, request }) => {
      const parsed = parseEnvelope(await readIngestBody(request));
      if (!parsed) return status(400, { error: "Invalid envelope format" });
      assertItemCount(
        parsed.items.length,
        "Envelope",
        parsed.items.some((item) => item.header.type === "replay_recording")
          ? ingestLimits().maxReplayItems
          : undefined,
      );
      return ingest(app, parsed, "envelope");
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/store/",
    async ({ app, request }) => {
      const rawBody = await readIngestBody(request);
      let event: { event_id?: unknown };
      try {
        event = JSON.parse(rawBody);
      } catch {
        return status(400, { error: "Invalid JSON" });
      }
      if (!event || typeof event !== "object" || Array.isArray(event))
        return status(400, { error: "The event must be a JSON object" });
      return ingest(
        app,
        {
          header: {
            event_id: usableEventId(event.event_id)
              ? event.event_id
              : crypto.randomUUID(),
            sent_at: new Date().toISOString(),
          },
          items: [
            {
              header: {
                type: "event",
                content_type: "application/json",
                length: rawBody.length,
              },
              payload: event,
            },
          ],
        },
        "store",
      );
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/logs",
    async ({ app, request }) => {
      if (app.platform !== "service")
        return status(400, { error: "Only service apps accept logs" });
      const { logConfig } = app;
      if (!logConfig)
        return status(400, {
          error: "Save a log setup for this app before sending logs",
        });
      const lines = (await readIngestBody(request, { growsWhenLarge: false }))
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      assertItemCount(lines.length, "Logs");
      if (lines.length === 0) return status(400, { error: "Empty log batch" });
      const now = new Date().toISOString();
      const stored = lines.flatMap((line) => {
        const mapped = mapRecord(line, logConfig, now);
        if (mapped.status === "fail") return [];
        const { event_id, message, level, timestamp, ...rest } =
          mapped.record as Record<string, unknown>;
        const eventId = usableEventId(event_id)
          ? event_id
          : crypto.randomUUID();
        return ingest(
          app,
          {
            header: { event_id: eventId, sent_at: now },
            items: [
              {
                header: {
                  type: "event",
                  content_type: "application/json",
                  length: line.length,
                },
                payload: {
                  event_id: eventId,
                  message,
                  level,
                  timestamp,
                  ...rest,
                },
              },
            ],
          },
          "log",
        );
      });
      if (stored.length === 0)
        return status(400, { error: "No log message found" });
      return { ids: (await Promise.all(stored)).map(({ id }) => id) };
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/otlp/v1/traces",
    async ({ app, request }) => {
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
