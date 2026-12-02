import { Elysia, status } from "elysia";
import {
  assertItemCount,
  readIngestBody,
  ingestLimits,
} from "../ingest-limits";
import { ingest, resolveAuthorizedApp } from "../domain/ingest";
import { parseEnvelope, usableEventId } from "../domain/envelope";
import { cache } from "../cache";
import { appServiceDAO } from "db/dao/apps";
import { extractSentryKey } from "../auth";
import { baselineTargets, defaultRegex, mapRecord } from "shared/log-pipeline";

export const ingestionRoutes = new Elysia()
  .post(
    "/:projectId/envelope/",
    async ({ request }) => {
      const app = await resolveAuthorizedApp(request);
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
    async ({ request }) => {
      const app = await resolveAuthorizedApp(request);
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
    async ({ request }) => {
      const { app, pipeline } = await logTarget(request);
      const lines = (await readIngestBody(request, { growsWhenLarge: false }))
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      assertItemCount(lines.length, "Logs");
      if (lines.length === 0) return status(400, { error: "Empty log batch" });
      const now = new Date().toISOString();
      const stored = lines.flatMap((line) => {
        const mapped = mapRecord(line, pipeline, now);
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
  );

async function logTarget(request: Request) {
  const key = extractSentryKey(request);
  const entry = key ? await cache.LOG_PIPELINE(key).catch(() => null) : null;
  if (entry?.value) return entry.value;
  const app = await resolveAuthorizedApp(request);
  if (app.platform !== "service")
    throw status(400, { error: "Only service apps accept logs" });
  const logConfig = (await appServiceDAO.find(app.id))?.logConfig;
  if (!logConfig)
    throw status(400, {
      error: "Save a log setup for this app before sending logs",
    });
  const target = {
    app: { projectId: app.projectId, id: app.id },
    pipeline: {
      ...logConfig,
      id: "stored",
      name: "log-mapping",
      regex: logConfig.regex || defaultRegex,
      targets: baselineTargets(),
      samples: "",
    },
  };
  await entry?.write(target).catch(() => {});
  return target;
}
