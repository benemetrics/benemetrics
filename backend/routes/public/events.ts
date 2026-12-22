import { Elysia, ElysiaCustomStatusResponse, status } from "elysia";
import {
  assertItemCount,
  readBytesCapped,
  readIngestBody,
  ingestLimits,
} from "../../ingest-limits";
import { authorizedApp } from "../../auth";
import { ingest, sdkItems } from "../../domain/ingest";
import { ingestOtlpTraces } from "../../domain/otlp-ingest";
import { convertOtlpLogs } from "../../domain/otlp-logs";
import { convertOtlpMetrics } from "../../domain/otlp-metrics";
import { decodeTraceRequest } from "../../protocol/otlp-proto";
import type {
  OtlpExportLogsServiceRequest,
  OtlpExportMetricsServiceRequest,
  OtlpExportTraceServiceRequest,
} from "../../protocol/otlp";
import {
  parseEnvelope,
  usableEventId,
  type ParsedEnvelope,
} from "../../domain/envelope";
import { mapRecord } from "shared/log-pipeline";
import { type } from "arktype";
import { scoreBody, scoreRow } from "../../domain/llm-scores";
import { metrics } from "../../nats";
import { TOPICS } from "../../topics";
import { pushSamples } from "../../domain/metrics-samples";
import { parsePrometheusText } from "../../domain/prometheus";

/** One event as an envelope of its own. */
const envelopeOf = (
  eventId: string,
  payload: unknown,
  length: number,
): ParsedEnvelope => ({
  header: { event_id: eventId, sent_at: new Date().toISOString() },
  items: [
    {
      header: { type: "event", content_type: "application/json", length },
      payload,
    },
  ],
});

const eventIdOf = (id: unknown) =>
  usableEventId(id) ? id : crypto.randomUUID();

export const ingestionRoutes = new Elysia()
  .resolve(authorizedApp)
  .post(
    "/:projectId/logs",
    async ({ app, request }) => {
      const { logConfig } = app;
      if (!logConfig)
        return status(400, {
          error: "Logs need a service app with a saved log setup",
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
        const record = mapped.record as Record<string, unknown>;
        const eventId = eventIdOf(record.event_id);
        return ingest(
          app,
          envelopeOf(eventId, { ...record, event_id: eventId }, line.length),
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
    "/:projectId/metrics",
    async ({ app, request }) => {
      if (app.platform !== "service")
        return status(400, { error: "Metrics need a service app" });
      const samples = parsePrometheusText(
        (await readIngestBody(request, { growsWhenLarge: false })).split("\n"),
        1001,
      );
      if (samples.length === 0)
        return status(400, { error: "No metric samples found" });
      if (samples.length > 1000)
        return status(413, { error: "At most 1000 metric samples per push" });
      await pushSamples(app, samples);
    },
    { parse: "none" },
  )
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
      return ingest(app, await sdkItems(app, parsed), "envelope");
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/store/",
    async ({ app, request }) => {
      const rawBody = await readIngestBody(request);
      const event = await Promise.try(JSON.parse, rawBody).catch(() => null);
      if (!event || typeof event !== "object" || Array.isArray(event))
        return status(400, { error: "The event must be a JSON object" });
      const envelope = envelopeOf(
        eventIdOf(event.event_id),
        event,
        rawBody.length,
      );
      return ingest(app, await sdkItems(app, envelope), "store");
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/otlp/v1/traces",
    async ({ app, request }) => {
      const limit = ingestLimits().maxOtlpBytes;
      if (
        request.headers
          .get("content-type")
          ?.startsWith("application/x-protobuf")
      ) {
        const gzip = request.headers.get("content-encoding") === "gzip";
        const decoded = await Promise.try(async () =>
          decodeTraceRequest(
            await readBytesCapped(
              (gzip
                ? request.body?.pipeThrough(new DecompressionStream("gzip"))
                : request.body) ?? null,
              limit,
            ),
            ingestLimits().maxOtlpSpans,
          ),
        ).catch((error) => {
          if (error instanceof ElysiaCustomStatusResponse) throw error;
          if (error instanceof RangeError && error.message === "Too many spans")
            throw status(413, {
              error: `OTLP request carries more than ${ingestLimits().maxOtlpSpans} spans`,
            });
          return null;
        });
        if (!decoded)
          return status(400, { error: "Invalid OTLP traces payload" });
        return ingestOtlpTraces(app, decoded);
      }
      const parsed = (await Promise.try(
        JSON.parse,
        await readIngestBody(request, {
          maxBytes: limit,
          growsWhenLarge: false,
        }),
      ).catch(() => null)) as OtlpExportTraceServiceRequest | null;
      if (!Array.isArray(parsed?.resourceSpans))
        return status(400, { error: "Invalid OTLP traces payload" });
      return ingestOtlpTraces(app, parsed);
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/llm/scores",
    async ({ app, request }) => {
      if (app.platform !== "ai")
        return status(400, { error: "Scores need an AI app" });
      const body = scoreBody(
        await Promise.try(
          JSON.parse,
          await readIngestBody(request, { growsWhenLarge: false }),
        ).catch(() => null),
      );
      if (body instanceof type.errors)
        return status(400, { error: body.summary });
      await metrics.push(TOPICS.LLM_SCORES, [
        scoreRow(body, body.source ?? "user", {
          projectId: app.projectId,
          appId: app.id,
          receivedAt: new Date().toISOString(),
        }),
      ]);
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/otlp/v1/metrics",
    async ({ app, request }) => {
      const parsed = (await Promise.try(
        JSON.parse,
        await readIngestBody(request, {
          maxBytes: ingestLimits().maxOtlpBytes,
          growsWhenLarge: false,
        }),
      ).catch(() => null)) as OtlpExportMetricsServiceRequest | null;
      if (!Array.isArray(parsed?.resourceMetrics))
        return status(400, { error: "Invalid OTLP metrics payload" });
      const samples = convertOtlpMetrics(parsed, 1001);
      if (samples === "delta")
        return status(400, {
          error: "Delta temporality is not supported; export cumulative",
        });
      if (samples.length > 1000)
        return status(413, { error: "At most 1000 metric samples per request" });
      await pushSamples(app, samples);
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/otlp/v1/logs",
    async ({ app, request }) => {
      if (app.platform !== "service")
        return status(400, { error: "Logs need a service app" });
      const parsed = (await Promise.try(
        JSON.parse,
        await readIngestBody(request, {
          maxBytes: ingestLimits().maxOtlpBytes,
          growsWhenLarge: false,
        }),
      ).catch(() => null)) as OtlpExportLogsServiceRequest | null;
      if (!Array.isArray(parsed?.resourceLogs))
        return status(400, { error: "Invalid OTLP logs payload" });
      const records = convertOtlpLogs(parsed, new Date().toISOString());
      assertItemCount(records.length, "Logs");
      const stored = records.map((record) => {
        const eventId = crypto.randomUUID();
        return ingest(
          app,
          envelopeOf(
            eventId,
            { ...record, event_id: eventId },
            JSON.stringify(record).length,
          ),
          "log",
        );
      });
      return { ids: (await Promise.all(stored)).map(({ id }) => id) };
    },
    { parse: "none" },
  );
