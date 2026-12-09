import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { appDAO, appServiceDAO } from "db/dao/apps";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { alertChannelDAO } from "db/dao/alerts/channels";
import {
  NO_THRESHOLD,
  normalizeRule,
  ruleFields,
} from "../../domain/alerting/rules";
import { issueDAO } from "db/dao/issues";
import { eventsDAO, metricsDAO, releaseEventsDAO } from "clickhouse";
import { summarizeReleases } from "../../domain/releases";
import { replayObjectPrefix } from "../../domain/ingest";
import { objectStore } from "../../object-store";
import { isDisallowedLiteral } from "../../domain/egress";
import { checkLogRegex } from "shared/log-pipeline";
import { forget, keys } from "../../cache";
import { forgetApps, isMutation } from "../../auth";
import {
  displayName,
  assertFound,
  cursorQuery,
  idCursorQuery,
} from "../../domain/route-schemas";
import { logConfigSchema, scrapeConfigSchema } from "shared/apps";
import { queueAppDelete } from "../../domain/app-delete";
import { live, TOPICS } from "../../nats";
import type { Authenticated } from ".";
import { issueRoutes } from "./issues";
import { metricsRoutes } from "./metrics";

const URL_TTL_SECONDS = 900;

const ruleParams = arktype({ appId: "string.uuid", ruleId: "string.uuid" });

async function assertChannelsInProject(
  channelIds: string[],
  projectId: string,
): Promise<void> {
  if (channelIds.length === 0) return;
  const requested = new Set(channelIds);
  const found = await alertChannelDAO.findExistingIds(projectId, [
    ...requested,
  ]);
  const unknown = requested.difference(new Set(found.map(({ id }) => id)));
  if (unknown.size > 0) {
    throw status(400, {
      error: `unknown alert channel ids for this project: ${[...unknown].join(", ")}`,
    });
  }
}

/** The context the app's child route modules receive. */
export type AppScoped = Authenticated<{
  app: { id: string; projectId: string; writable: boolean };
}>;

export const appsRoutes = new Elysia<"/apps/:appId", Authenticated>({
  prefix: "/apps/:appId",
})
  // Nested routes add their own path params; "+": "ignore" keeps them, since
  // ArkType cannot delete keys from Bun's non-configurable router params.
  .guard({ params: arktype({ "+": "ignore", appId: "string.uuid" }) })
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
  .use(issueRoutes)
  .use(metricsRoutes)
  .get(
    "/",
    async ({ app }) => (await appDAO.findById(app.id)) ?? status(404, ""),
  )
  .patch(
    "/",
    async ({ app, body }) =>
      (await appDAO.update(app.id, body)) ?? status(404, ""),
    { body: arktype({ name: displayName }).onUndeclaredKey("reject") },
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
      await assertChannelsInProject(channelIds, app.projectId);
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
      if (channelIds) await assertChannelsInProject(channelIds, app.projectId);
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
  // The app's measurement names, by prefix (`q`), for the rule editor.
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
  .get("/releases", async ({ app }) => {
    const releases = await releaseEventsDAO.list(app.projectId, app.id);
    return summarizeReleases(
      releases,
      await issueDAO.findByIdentity(app.id, [
        ...new Set(
          releases.flatMap((release) =>
            release.issues.map((issue) => issue.fingerprint),
          ),
        ),
      ]),
    );
  })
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
    "/scrape-config",
    async ({ app, body: scrapeConfig }) => {
      if (isDisallowedLiteral(scrapeConfig.url))
        return status(400, {
          error: "Scrape URLs must not target disallowed addresses",
        });
      const { publicKey: _, ...saved } = await appServiceDAO.set(app.id, {
        scrapeConfig,
        scrapedAt: null,
      });
      return saved;
    },
    { body: scrapeConfigSchema },
  )
  .delete("/scrape-config", async ({ app }) => {
    await appServiceDAO.clearScrapeConfig(app.id);
  })
  // Queued, then deleted at once: the job deletes the app's issues a page
  // at a time and, with `purge`, queues its purge. Queued first, so a
  // failed publish changes nothing (500) and a failed delete still leaves
  // the job to delete the app.
  .delete(
    "/",
    async ({ app, query }) => {
      await queueAppDelete({
        projectId: app.projectId,
        appId: app.id,
        purge: query.purge === "true",
      });
      await forgetApps(await appDAO.delete(app.id));
    },
    { query: arktype({ purge: "'true' | 'false'?" }) },
  )
  .get(
    "/events",
    async ({ app, query }) => ({
      data: (
        await eventsDAO.list({
          ...query,
          projectId: app.projectId,
          appId: app.id,
        })
      ).map(({ id, receivedAt, envelopeItems }) => ({
        id,
        receivedAt,
        envelopeItems,
      })),
    }),
    {
      query: arktype({
        cursor: "string?",
        limit: "string.integer.parse?",
        since: "string.date.iso?",
        until: "string.date.iso?",
        level: "'fatal' | 'error' | 'warning' | 'info'?",
      }),
    },
  )
  // The app's live events, as `/events` returns them (see `live`).
  .get(
    "/events/live",
    async function* ({ app, query: { since }, request, server, set }) {
      set.headers["content-type"] = "application/x-ndjson";
      server?.timeout(request, 0);
      yield* live(`${TOPICS.LIVE}.events.${app.id}`, since);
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
          available: true,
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
        return {
          replayId,
          available: false,
          expiresAt: null,
          segments: [],
          nextCursor: null,
          hasMore: false,
        };
      }
    },
    {
      params: arktype({ appId: "string.uuid", replayId: "string" }),
      query: cursorQuery,
    },
  );
