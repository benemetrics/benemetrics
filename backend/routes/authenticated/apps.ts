import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { appAiDAO, appDAO, appServiceDAO } from "db/dao/apps";
import { alertRuleDAO } from "db/dao/alerts/rules";
import {
  NO_THRESHOLD,
  normalizeRule,
  ruleFields,
} from "../../domain/alerting/rules";
import { issueDAO } from "db/dao/issues";
import { eventsDAO, issueEventsDAO, metricsDAO, releaseEventsDAO } from "clickhouse";
import { chLimit } from "clickhouse/cursor";
import { summarizeReleases } from "../../domain/releases";
import { replayObjectPrefix } from "../../domain/replays";
import { objectStore } from "../../object-store";
import { checkLogRegex } from "shared/log-pipeline";
import { cached, forget, keys } from "../../cache";
import { isMutation } from "../../auth";
import {
  displayName,
  assertFound,
  cursorQuery,
  idCursorQuery,
} from "../../domain/route-schemas";
import { aiConfigSchema, allowedOriginsSchema, logConfigSchema } from "shared/apps";
import { live, TOPICS } from "../../nats";
import type { Authenticated } from ".";
import { issueRoutes } from "./issues";
import { metricsRoutes } from "./metrics";
import { metricCardRoutes } from "./metric-cards";
import { llmRoutes } from "./llm";
import { aiSettingsRoutes } from "./ai-settings";

const URL_TTL_SECONDS = 900;

const ruleParams = arktype({ appId: "string.uuid", ruleId: "string.uuid" });

/** The context the app's child route modules receive. */
export type AppScoped = Authenticated<{
  app: { id: string; projectId: string; writable: boolean };
}>;

export const appsRoutes = new Elysia<"/apps/:appId", Authenticated>({
  prefix: "/apps/:appId",
})
  // Nested routes add their own path params; "+": "ignore" keeps them, since
  // ArkType cannot delete keys from Bun's non-configurable router params.
  // "standalone" runs this beside a route's own params; without it the
  // guard's schema replaces them and a bad nested id is never rejected.
  .guard({ schema: "standalone", params: arktype({ "+": "ignore", appId: "string.uuid" }) })
  .resolve(async ({ params: { appId }, access, request }) => {
    const app = await access.app(appId);
    // A delete outside the scope is a no-op 200: repeats succeed, and the
    // answer matches a real delete, so it leaks nothing.
    if (!app)
      return request.method === "DELETE" ? status(200) : status(404, "");
    if (isMutation(request) && !app.writable)
      return status(403, { error: "Write access required" });
    return { app };
  })
  .use(metricsRoutes)
  .get(
    "/measurements",
    ({ app, query: { q, ...page } }) =>
      metricsDAO.listMeasurements({
        ...page,
        prefix: q,
        projectId: app.projectId,
        appId: app.id,
      }),
    {
      query: arktype({
        "q?": "string <= 200",
        "cursor?": "string",
        "limit?": "string.integer.parse",
      }),
    },
  )
  .get("/releases", async ({ app, query }) => {
    let after: { firstSeen: string; version: string } | undefined;
    if (query.cursor) {
      try {
        const value = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8"));
        if (
          typeof value.firstSeen !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.firstSeen) ||
          !Number.isFinite(Date.parse(value.firstSeen)) ||
          typeof value.version !== "string" ||
          value.version.length < 1 || value.version.length > 200
        ) throw new Error("invalid cursor");
        after = value;
      } catch {
        return status(400, { error: "Invalid release cursor" });
      }
    }
    const limit = chLimit(query.limit);
    const rows = await releaseEventsDAO.list(app.projectId, app.id, { limit, after });
    const releases = rows.slice(0, limit);
    const data = summarizeReleases(releases, await issueDAO.findReleaseStates(app.id, [
      ...new Set(releases.flatMap((release) => release.issues.map((issue) => issue.fingerprint))),
    ]));
    const last = data.at(-1);
    return {
      data,
      nextCursor: rows.length > limit && last
        ? Buffer.from(JSON.stringify({ firstSeen: last.firstSeen, version: last.version })).toString("base64url")
        : null,
    };
  }, { query: cursorQuery })
  .get("/releases/totals", async ({ app }) =>
    (await cached(keys.releases(app.projectId, app.id), { totals: () => releaseEventsDAO.totals(app.projectId, app.id) })).totals,
  )
  .get("/crash-free", async ({ app }) =>
    (await cached(keys.releases(app.projectId, app.id), { crashFree: () => releaseEventsDAO.crashFree(app.projectId, app.id) })).crashFree,
  )
  .guard(
    { beforeHandle: ({ keyed }) => (keyed ? status(403, { error: "Forbidden" }) : undefined) },
    (forbiddenToKeys) =>
      forbiddenToKeys
        .use(issueRoutes)
        .use(metricCardRoutes)
        .use(llmRoutes)
        .use(aiSettingsRoutes)
        .get(
          "/",
          async ({ app }) => (await appDAO.findById(app.id)) ?? status(404, ""),
        )
        .patch(
          "/",
          async ({ app, body }) => {
            const updated = await appDAO.update(app.id, body);
            if (!updated) return status(404, "");
            await forget(keys.apps.byPublicKey(updated.publicKey));
            return updated;
          },
          {
            body: arktype({
              name: displayName,
              "allowedOrigins?": allowedOriginsSchema,
            }).onUndeclaredKey("reject"),
          },
        )
        .get(
          "/rules",
          ({ app, query }) => alertRuleDAO.listPaged({ ...query, appId: app.id }),
          { query: idCursorQuery },
        )
        .post(
          "/rules",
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
          {
            body: arktype({ ...ruleFields, name: displayName }).onUndeclaredKey(
              "reject",
            ),
          },
        )
        .patch(
          "/rules/:ruleId",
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
          {
            params: ruleParams,
            body: arktype({
              ...ruleFields,
              "name?": displayName,
              isEnabled: "boolean?",
            }).onUndeclaredKey("reject"),
          },
        )
        .delete(
          "/rules/:ruleId",
          async ({ app, params: { ruleId } }) => {
            await alertRuleDAO.delete(app.id, ruleId);
          },
          { params: ruleParams },
        )
        .post("/rotate-key", async ({ app }) => {
          const rotated = await appDAO.rotatePublicKey(app.id);
          if (!rotated) return status(404, "");
          const { oldPublicKey, ...rest } = rotated;
          await forget(keys.apps.byPublicKey(oldPublicKey));
          return rest;
        })
        .put(
          "/log-config",
          async ({ app, body: logConfig }) => {
            if (logConfig.format === "regex" && logConfig.regex !== "") {
              const problem = checkLogRegex(logConfig.regex);
              if (problem) return status(400, { error: problem });
            }
            const { publicKey, ...saved } = await appServiceDAO.set(app.id, {
              logConfig,
            });
            await forget(keys.apps.byPublicKey(publicKey));
            return saved;
          },
          { body: logConfigSchema },
        )
        .put(
          "/ai-config",
          async ({ access, app, body: aiConfig }) => {
            if (!access.isAdmin) return status(403, { error: "Admin access required" });
            for (const pattern of aiConfig.redactions) {
              const problem = checkLogRegex(pattern);
              if (problem) return status(400, { error: problem });
            }
            const { publicKey, ...saved } = await appAiDAO.set(app.id, { aiConfig });
            await forget(keys.apps.byPublicKey(publicKey));
            return saved;
          },
          { body: aiConfigSchema },
        )
        .get(
          "/events",
          async ({ app, query: { cursor, before, ...query } }) => {
            const timestamp = before && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d{1,3})?Z?$/.test(before)
              ? new Date(`${before.replace(" ", "T")}${before.endsWith("Z") ? "" : "Z"}`)
              : null;
            if (!!cursor !== !!before || (before && (!timestamp || !Number.isFinite(timestamp.getTime()))))
              return status(400, { error: "Invalid event cursor" });
            return {
              data: (
                await eventsDAO.list({
                  ...query,
                  ...(cursor && timestamp ? { cursor: { id: cursor, timestamp: timestamp.toISOString() } } : {}),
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
        )
        .get(
          "/events/live",
          async function* ({ app, query: { since }, request, server, set }) {
            set.headers["content-type"] = "application/x-ndjson";
            server?.timeout(request, 0);
            yield* live(`${TOPICS.LIVE}.events.${app.id}`, since, request.signal);
          },
          { query: arktype({ "since?": "string.date.iso" }) },
        )
        .get(
          "/events/:eventId",
          async ({ app, params: { eventId } }) => {
            const { id, receivedAt, envelopeItems } = await assertFound(
              eventsDAO.findById(eventId, app.projectId, app.id),
            );
            return { id, receivedAt, envelopeItems };
          },
          { params: arktype({ appId: "string.uuid", eventId: "string" }) },
        )
        .get(
          "/events/:eventId/issue",
          async ({ app, params: { eventId } }) => {
            const field = `event:${eventId}`;
            const id = (await cached(keys.issues(app.id), {
              [field]: async () => {
                const fingerprint = await issueEventsDAO.fingerprintOf(app.id, eventId);
                const [issue] = fingerprint ? await issueDAO.findByIdentity(app.id, [fingerprint]) : [];
                return issue?.id;
              },
            }))[field];
            return id ? { id } : status(404, "");
          },
          { params: arktype({ appId: "string.uuid", eventId: "string" }) },
        )
        .get(
          "/replays/:replayId",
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
              const nextCursor = page.isTruncated
                ? (contents.at(-1)?.key ?? null)
                : null;
              return {
                replayId,
                expiresAt: new Date(
                  Date.now() + URL_TTL_SECONDS * 1000,
                ).toISOString(),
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
          {
            params: arktype({ appId: "string.uuid", replayId: "string" }),
            query: cursorQuery,
          },
        )
  );
