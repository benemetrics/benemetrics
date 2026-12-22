import { Elysia, ElysiaCustomStatusResponse, status } from "elysia";
import {
  assertItemCount,
  readIngestBody,
  readIngestBytes,
  readIngestJson,
  ingestLimits,
} from "../../ingest-limits";
import { authorizedApp } from "../../auth";
import { ingest, sdkItems } from "../../domain/ingest";
import { decodeOtlpTraces, ingestOtlpTraces } from "../../domain/otlp-ingest";
import { convertOtlpLogs } from "../../domain/otlp-logs";
import { convertOtlpMetrics } from "../../domain/otlp-metrics";
import type {
  OtlpExportLogsServiceRequest,
  OtlpExportMetricsServiceRequest,
  OtlpExportTraceServiceRequest,
} from "../../protocol/otlp";
import { otlpLogs, otlpMetrics, otlpTraces } from "../../protocol/otlp";
import { valid } from "../../protocol/valid";
import { eventEnvelope, parseEnvelope } from "../../domain/envelope";
import { mapRecord } from "shared/log-pipeline";
import { type } from "arktype";
import { id, sentryEvent, type SentryEvent } from "../../protocol/sentry";
import { scoreBody, scoreRow } from "../../domain/llm-scores";
import { metrics } from "../../nats";
import { TOPICS } from "../../topics";
import { maxSamples, pushSamples } from "../../domain/metrics-samples";
import { parsePrometheusText } from "../../domain/prometheus";

const ingestLogs = async (
  app: { projectId: string; id: string },
  records: SentryEvent[],
) => ({
  ids: (
    await Promise.all(
      records.map((record) => ingest(app, eventEnvelope(record), "log")),
    )
  ).map(({ id }) => id),
});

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
      const lines = (await readIngestBody(request))
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      assertItemCount(lines.length, "Logs");
      if (lines.length === 0) return status(400, { error: "Empty log batch" });
      const now = new Date().toISOString();
      const records = lines.flatMap((line) => {
        const mapped = mapRecord(line, logConfig, now);
        if (mapped.status === "fail") return [];
        const { event_id, ...rest } = mapped.record;
        const record = id.allows(event_id) ? mapped.record : rest;
        return sentryEvent.allows(record) ? [record as SentryEvent] : [];
      });
      if (records.length === 0)
        return status(400, { error: "No log message found" });
      return ingestLogs(app, records);
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/metrics",
    async ({ app, request }) => {
      if (app.platform !== "service")
        return status(400, { error: "Metrics need a service app" });
      const samples = parsePrometheusText(
        (await readIngestBody(request)).split("\n"),
        maxSamples + 1,
      );
      if (samples.length === 0)
        return status(400, { error: "No metric samples found" });
      await pushSamples(app, samples);
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/envelope/",
    async ({ app, request }) => {
      const parsed = parseEnvelope(await readIngestBody(request, { growsWhenLarge: true }));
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
      const event = valid<SentryEvent>(
        sentryEvent,
        await readIngestJson(request, { growsWhenLarge: true }),
        "event",
      );
      return ingest(app, await sdkItems(app, eventEnvelope(event)), "store");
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
        const bytes = await readIngestBytes(request, { maxBytes: limit }).catch(
          (error) => {
            throw error instanceof ElysiaCustomStatusResponse
              ? error
              : status(400, { error: "Invalid OTLP traces payload" });
          },
        );
        return ingestOtlpTraces(app, decodeOtlpTraces(bytes));
      }
      return ingestOtlpTraces(
        app,
        valid<OtlpExportTraceServiceRequest>(
          otlpTraces,
          await readIngestJson(request, { maxBytes: limit }),
          "OTLP traces payload",
        ),
      );
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/llm/scores",
    async ({ app, request }) => {
      if (app.platform !== "ai")
        return status(400, { error: "Scores need an AI app" });
      const body = scoreBody(
        await readIngestJson(request),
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
      const parsed = valid<OtlpExportMetricsServiceRequest>(
        otlpMetrics,
        await readIngestJson(request, { maxBytes: ingestLimits().maxOtlpBytes }),
        "OTLP metrics payload",
      );
      const samples = convertOtlpMetrics(parsed, maxSamples + 1);
      if (samples === "delta")
        return status(400, {
          error: "Delta temporality is not supported; export cumulative",
        });
      await pushSamples(app, samples);
    },
    { parse: "none" },
  )
  .post(
    "/:projectId/otlp/v1/logs",
    async ({ app, request }) => {
      if (app.platform !== "service")
        return status(400, { error: "Logs need a service app" });
      const parsed = valid<OtlpExportLogsServiceRequest>(
        otlpLogs,
        await readIngestJson(request, { maxBytes: ingestLimits().maxOtlpBytes }),
        "OTLP logs payload",
      );
      const records = convertOtlpLogs(parsed, new Date().toISOString());
      assertItemCount(records.length, "Logs");
      return ingestLogs(app, records);
    },
    { parse: "none" },
  );
