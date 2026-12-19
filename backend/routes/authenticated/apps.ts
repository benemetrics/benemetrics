import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { appDAO, appServiceDAO } from "db/dao/apps";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { NO_THRESHOLD, normalizeRule, ruleFields } from "../../domain/alerting/rules";
import { issueDAO } from "db/dao/issues";
import { eventsDAO, issueEventsDAO, metricsDAO, releaseEventsDAO } from "clickhouse";
import { chLimit } from "clickhouse/cursor";
import { summarizeReleases } from "../../domain/releases";
import { replayObjectPrefix } from "../../domain/ingest";
import { objectStore } from "../../object-store";
import { checkLogRegex } from "shared/log-pipeline";
import { forget, keys } from "../../cache";
import { isMutation } from "../../auth";
import { displayName, assertFound, cursorQuery, idCursorQuery } from "../../domain/route-schemas";
import { allowedOriginsSchema, logConfigSchema } from "shared/apps";
import { live, TOPICS } from "../../nats";
import type { Authenticated } from ".";
import { issueRoutes } from "./issues";
import { metricsRoutes } from "./metrics";
import { metricCardRoutes } from "./metric-cards";

const URL_TTL_SECONDS = 900;

const ruleParams = arktype({ appId: "string.uuid", ruleId: "string.uuid" });

/** The context the app's child route modules receive. */
export type AppScoped = Authenticated<{
  app: { id: string; projectId: string; writable: boolean };
}>;

export const appsRoutes = new Elysia<"/apps/:appId", "local", Authenticated>({
  prefix: "/apps/:appId",
})
  // Nested routes add their own path params; "+": "ignore" keeps them, since
  // ArkType cannot delete keys from Bun's non-configurable router params.
  .guard({ params: arktype({ "+": "ignore", appId: "string.uuid" }) })
  .derive(async ({ params: { appId }, access, request }) => {
    const app = await access.app(appId);
    // A delete outside the scope is a no-op 200: repeats succeed, and the
    // answer matches a real delete, so it leaks nothing.
    if (!app) return request.method === "DELETE" ? status(200) : status(404, "");
    if (isMutation(request) && !app.writable)
      return status(403, { error: "Write access required" });
    return { app };
  })
  .use(metricsRoutes)
  .get(
    "/measurements",
    {
      query: arktype({
        "q?": "string <= 200",
        "cursor?": "string",
        "limit?": "string.integer.parse",
      }),
    },
    ({ app, query: { q, ...page } }) =>
      metricsDAO.listMeasurements({
        ...page,
        prefix: q,
        projectId: app.projectId,
        appId: app.id,
      }),
  )
  .get("/releases", { query: cursorQuery }, async ({ app, query }) => {
    let after: { firstSeen: string; version: string } | undefined;
    if (query.cursor) {
      try {
        const value = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8"));
        if (
          typeof value.firstSeen !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.firstSeen) ||
          !Number.isFinite(Date.parse(value.firstSeen)) ||
          typeof value.version !== "string" ||
          value.version.length < 1 ||
          value.version.length > 200
        )
          throw new Error("invalid cursor");
        after = value;
      } catch {
        return status(400, { error: "Invalid release cursor" });
      }
    }
    const limit = chLimit(query.limit);
    const rows = await releaseEventsDAO.list(app.projectId, app.id, { limit, after });
    const releases = rows.slice(0, limit);
    const data = summarizeReleases(
      releases,
      await issueDAO.findReleaseStates(app.id, [
        ...new Set(releases.flatMap((release) => release.issues.map((issue) => issue.fingerprint))),
      ]),
    );
    const last = data.at(-1);
    return {
      data,
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({ firstSeen: last.firstSeen, version: last.version }),
            ).toString("base64url")
          : null,
    };
  })
  .get("/releases/totals", ({ app }) => releaseEventsDAO.totals(app.projectId, app.id))
  .get("/crash-free", ({ app }) => releaseEventsDAO.crashFree(app.projectId, app.id))
  .onBeforeHandle(({ keyed }) => {
    if (keyed) return status(403, { error: "Forbidden" });
  })
  .use(issueRoutes)
  .use(metricCardRoutes)
  .get("/", async ({ app }) => (await appDAO.findById(app.id)) ?? status(404, ""))
  .patch(
    "/",
    {
      body: arktype({
        name: displayName,
        "allowedOrigins?": allowedOriginsSchema,
      }).onUndeclaredKey("reject"),
    },
    async ({ app, body }) => {
      const updated = await appDAO.update(app.id, body);
      if (!updated) return status(404, "");
      await forget(keys.apps.byPublicKey(updated.publicKey));
      return updated;
    },
  )
  .get("/rules", { query: idCursorQuery }, ({ app, query }) =>
    alertRuleDAO.listPaged({ ...query, appId: app.id }),
  )
  .post(
    "/rules",
    {
      body: arktype({ ...ruleFields, name: displayName }).onUndeclaredKey("reject"),
    },
    async ({ app, body }) => {
      const { channelIds = [], ...rule } = body;
      return alertRuleDAO.create(
        {
          ...rule,
          ...normalizeRule({ trigger: "threshold", ...NO_THRESHOLD }, rule),
          appId: app.id,
        },
        channelIds,
      );
    },
  )
  .patch(
    "/rules/:ruleId",
    {
      params: ruleParams,
      body: arktype({
        ...ruleFields,
        "name?": displayName,
        isEnabled: "boolean?",
      }).onUndeclaredKey("reject"),
    },
    async ({ app, params: { ruleId }, body }) => {
      const { channelIds, ...patch } = body;
      return assertFound(
        alertRuleDAO.updateMerged(
          app.id,
          ruleId,
          (rule) => ({ ...patch, ...normalizeRule(rule, patch) }),
          channelIds,
        ),
      );
    },
  )
  .delete("/rules/:ruleId", { params: ruleParams }, async ({ app, params: { ruleId } }) => {
    await alertRuleDAO.delete(app.id, ruleId);
  })
  .post("/rotate-key", async ({ app }) => {
    const rotated = await appDAO.rotatePublicKey(app.id);
    if (!rotated) return status(404, "");
    const { oldPublicKey, ...rest } = rotated;
    await forget(keys.apps.byPublicKey(oldPublicKey));
    return rest;
  })
  .put("/log-config", { body: logConfigSchema }, async ({ app, body: logConfig }) => {
    if (logConfig.format === "regex" && logConfig.regex !== "") {
      const problem = checkLogRegex(logConfig.regex);
      if (problem) return status(400, { error: problem });
    }
    const { publicKey, ...saved } = await appServiceDAO.set(app.id, {
      logConfig,
    });
    await forget(keys.apps.byPublicKey(publicKey));
    return saved;
  })
  .get(
    "/events",
    {
      query: arktype({
        cursor: "string?",
        before: "string <= 40?",
        limit: "string.integer.parse?",
        since: "string.date.iso?",
        until: "string.date.iso?",
        level: "'fatal' | 'error' | 'warning' | 'info'?",
      }),
    },
    async ({ app, query: { cursor, before, ...query } }) => {
      const timestamp =
        before && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d{1,3})?Z?$/.test(before)
          ? new Date(`${before.replace(" ", "T")}${before.endsWith("Z") ? "" : "Z"}`)
          : null;
      if (
        !!cursor !== !!before ||
        (before && (!timestamp || !Number.isFinite(timestamp.getTime())))
      )
        return status(400, { error: "Invalid event cursor" });
      return {
        data: (
          await eventsDAO.list({
            ...query,
            ...(cursor && timestamp
              ? { cursor: { id: cursor, timestamp: timestamp.toISOString() } }
              : {}),
            projectId: app.projectId,
            appId: app.id,
          })
        ).map(({ id, receivedAt, envelopeItems }) => ({
          id,
          receivedAt,
          envelopeItems,
        })),
      };
    },
  )
  .get(
    "/events/live",
    { query: arktype({ "since?": "string.date.iso" }) },
    async function* ({ app, query: { since }, request, server, set }) {
      set.headers["content-type"] = "application/x-ndjson";
      server?.timeout(request, 0);
      yield* live(`${TOPICS.LIVE}.events.${app.id}`, since, request.signal);
    },
  )
  .get(
    "/events/:eventId",
    { params: arktype({ appId: "string.uuid", eventId: "string" }) },
    async ({ app, params: { eventId } }) => {
      const { id, receivedAt, envelopeItems } = await assertFound(
        eventsDAO.findById(eventId, app.projectId, app.id),
      );
      return { id, receivedAt, envelopeItems };
    },
  )
  .get(
    "/events/:eventId/issue",
    { params: arktype({ appId: "string.uuid", eventId: "string" }) },
    async ({ app, params: { eventId } }) => {
      const fingerprint = await issueEventsDAO.fingerprintOf(app.id, eventId);
      const [issue] = fingerprint ? await issueDAO.findByIdentity(app.id, [fingerprint]) : [];
      return issue ? { id: issue.id } : status(404, "");
    },
  )
  .get(
    "/replays/:replayId",
    {
      params: arktype({ appId: "string.uuid", replayId: "string" }),
      query: cursorQuery,
    },
    async ({ app, params: { replayId }, query }) => {
      // The prefix comes from the scope-checked app, never from the
      // request, so a replay id can only address this app's segments.
      const prefix = replayObjectPrefix(app.projectId, app.id, replayId);
      const { cursor } = query;
      if (cursor && !cursor.startsWith(prefix))
        return status(400, { error: "Invalid replay cursor" });
      try {
        const objects = objectStore();
        const page = await objects.list({
          prefix,
          maxKeys: Math.min(Math.max(query.limit ?? 10, 1), 50),
          ...(cursor ? { startAfter: cursor } : {}),
        });
        const contents = page.contents ?? [];
        const nextCursor = page.isTruncated ? (contents.at(-1)?.key ?? null) : null;
        return {
          replayId,
          expiresAt: new Date(Date.now() + URL_TTL_SECONDS * 1000).toISOString(),
          segments: contents.map((entry) => ({
            key: entry.key,
            url: objects.presign(entry.key, { expiresIn: URL_TTL_SECONDS }),
            bytes: entry.size ?? 0,
          })),
          nextCursor,
          hasMore: nextCursor !== null,
        };
      } catch (e) {
        console.error("[replays] object store list failed:", e);
        return status(503, { error: "Replay storage temporarily unavailable" });
      }
    },
  );
