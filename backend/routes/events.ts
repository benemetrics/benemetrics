import { Elysia, status } from "elysia";
import {
  assertItemCount,
  readIngestBody,
  ingestLimits,
} from "../ingest-limits";
import { ingest, resolveAuthorizedApp } from "../domain/ingest";
import { parseEnvelope, type ParsedEnvelope } from "../domain/envelope";
import { cache } from "../cache";
import { appServiceDAO } from "db/dao/apps";
import { extractSentryKey } from "../auth";
import {
  baselineTargets,
  defaultRegex,
  mapRecord,
  type Pipeline,
} from "shared/log-pipeline";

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
            event_id:
              typeof event.event_id === "string" && event.event_id
                ? event.event_id
                : crypto.randomUUID(),
            sent_at: new Date().toISOString(),
          } as ParsedEnvelope["header"],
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
      const requestKey = extractSentryKey(request);
      // The resolved app and its parsed pipeline are cached per credential:
      // a hit ingests without touching Postgres. Rule saves, key rotations
      // and app deletes invalidate the key's generation; a Redis failure
      // falls back to DB.
      // A missing key skips the cache and fails closed in resolveAuthorizedApp.
      const entry = requestKey
        ? await cache.LOG_PIPELINE(requestKey).catch(() => null)
        : null;
      const hit = entry?.value ?? null;
      let app: { projectId: string; id: string };
      let pipeline: Pipeline;
      if (hit) {
        app = hit.app;
        pipeline = hit.pipeline;
      } else {
        const resolved = await resolveAuthorizedApp(request);
        // Only a service app ingests logs; a miss is the only path here, and
        // only service apps are cached, so a hit needs no check.
        if (resolved.platform !== "service")
          return status(400, { error: "Only service apps accept logs" });
        app = resolved;
        const stored = (await appServiceDAO.find(resolved.id))?.logConfig;
        // Without a saved setup there is no mapping to apply: the field names
        // of a log are the app's own. Not cached, so the first save applies.
        if (!stored)
          return status(400, {
            error: "Save a log setup for this app before sending logs",
          });
        pipeline = {
          ...stored,
          id: "stored",
          name: "log-mapping",
          regex: stored.regex || defaultRegex,
          targets: baselineTargets(),
          samples: "",
        };
        try {
          await entry?.write({
            app: { projectId: resolved.projectId, id: resolved.id },
            pipeline,
          });
        } catch {}
      }
      const lines = (await readIngestBody(request, { growsWhenLarge: false }))
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      assertItemCount(lines.length, "Logs");
      if (lines.length === 0) return status(400, { error: "Empty log batch" });
      const now = new Date().toISOString();
      // One stored event per line, so the Events tab lists every line with
      // its own level.
      const stored = [];
      for (const line of lines) {
        const mapped = mapRecord(line, pipeline, now);
        if (mapped.status === "fail") continue;
        const { event_id, message, level, timestamp, ...rest } =
          mapped.record as Record<string, unknown>;
        const eventId =
          typeof event_id === "string" && event_id
            ? event_id
            : crypto.randomUUID();
        stored.push(
          ingest(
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
          ),
        );
      }
      if (stored.length === 0)
        return status(400, { error: "No log message found" });
      return { ids: (await Promise.all(stored)).map(({ id }) => id) };
    },
    { parse: "none" },
  );
