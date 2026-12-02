import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { appDAO, appServiceDAO } from "db/dao/apps";
import { sourceMapTokenDAO } from "db/dao/source-maps/tokens";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { alertChannelDAO } from "db/dao/alerts/channels";
import {
  NO_THRESHOLD,
  normalizeRule,
  ruleFields,
} from "../domain/alerting/rules";
import { issueDAO } from "db/dao/issues";
import { eventsDAO, metricsDAO, releaseEventsDAO } from "clickhouse";
import { summarizeReleases } from "../domain/releases";
import { objectStore, replayObjectPrefix } from "../domain/ingest";
import { isDisallowedLiteral } from "../domain/egress";
import { checkLogRegex } from "shared/log-pipeline";
import { invalidate } from "../cache";
import {
  assertAccess,
  invalidatePermissions,
  permissions,
  requireAdmin,
} from "../auth";
import {
  displayName,
  assertFound,
  cursorQuery,
  idCursorQuery,
} from "../domain/route-schemas";
import { logConfigSchema, scrapeConfigSchema } from "shared/apps";
import { queueAppPurge } from "../domain/app-purge";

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

export const appsRoutes = new Elysia({ prefix: "/apps" })
  .resolve(permissions)
  .group(
    "/:appId",
    {
      params: arktype({ "+": "ignore", appId: "string.uuid" }),
    },
    (group) =>
      group
        .resolve(({ params: { appId }, perms, request }) => {
          const projectId = perms.apps[appId];
          assertAccess(request, perms, projectId);
          return { projectId };
        })
        .get("/", ({ params: { appId } }) => appDAO.findById(appId))
        .patch(
          "/",
          ({ params: { appId }, body }) => appDAO.update(appId, body),
          { body: arktype({ name: displayName }).onUndeclaredKey("reject") },
        )
        .get(
          "/rules",
          ({ params: { appId }, query }) =>
            alertRuleDAO.listPaged({
              appId,
              cursor: query.cursor,
              limit: query.limit,
            }),
          { query: idCursorQuery },
        )
        .post(
          "/rules",
          async ({ params: { appId }, projectId, body }) => {
            const { channelIds = [], ...rule } = body;
            await assertChannelsInProject(channelIds, projectId);
            return alertRuleDAO.create(
              {
                ...rule,
                ...normalizeRule(
                  { trigger: "threshold", ...NO_THRESHOLD },
                  rule,
                ),
                appId,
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
          async ({ params: { appId, ruleId }, projectId, body }) => {
            await assertFound(alertRuleDAO.findInApp(appId, ruleId));
            const { channelIds, ...patch } = body;
            if (channelIds)
              await assertChannelsInProject(channelIds, projectId);
            return assertFound(
              alertRuleDAO.updateMerged(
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
          async ({ params: { appId, ruleId } }) => {
            await alertRuleDAO.delete(appId, ruleId);
            return { success: true };
          },
          { params: ruleParams },
        )
        .get(
          "/measurements",
          ({ params: { appId }, projectId, query }) =>
            metricsDAO.listMeasurements({
              projectId,
              appId,
              cursor: query.cursor,
              limit: query.limit,
            }),
          { query: cursorQuery },
        )
        .get("/releases", async ({ params: { appId }, projectId }) => {
          const releases = await releaseEventsDAO.list(projectId, appId);
          return summarizeReleases(
            releases,
            await issueDAO.findByIdentity(appId, [
              ...new Set(
                releases.flatMap((release) =>
                  release.issues.map((issue) => issue.fingerprint),
                ),
              ),
            ]),
          );
        })
        .post("/rotate-key", async ({ params: { appId } }) => {
          const rotated = await appDAO.rotatePublicKey(appId);
          await invalidate("apps");
          return rotated;
        })
        .guard({}, (service) =>
          service
            .onBeforeHandle(async ({ params: { appId } }) => {
              if ((await appDAO.findById(appId))?.platform !== "service")
                return status(400, {
                  error: "Only service apps have log and scrape setup",
                });
            })
            .put(
              "/log-config",
              async ({ params: { appId }, body: logConfig }) => {
                if (logConfig.format === "regex" && logConfig.regex !== "") {
                  const problem = checkLogRegex(logConfig.regex);
                  if (problem) return status(400, { error: problem });
                }
                const saved = await appServiceDAO.set(appId, { logConfig });
                await invalidate("apps");
                return saved;
              },
              { body: logConfigSchema },
            )
            .put(
              "/scrape-config",
              async ({ params: { appId }, body: scrapeConfig }) => {
                if (isDisallowedLiteral(scrapeConfig.url))
                  return status(400, {
                    error: "Scrape URLs must not target disallowed addresses",
                  });
                return appServiceDAO.set(appId, {
                  scrapeConfig,
                  scrapedAt: null,
                });
              },
              { body: scrapeConfigSchema },
            )
            .delete("/scrape-config", ({ params: { appId } }) =>
              appServiceDAO.set(appId, { scrapeConfig: null }),
            ),
        )
        .group("/source-map-token", (token) =>
          token
            .onBeforeHandle(({ user }) => requireAdmin(user))
            .get(
              "",
              async ({ params: { appId } }) =>
                (await sourceMapTokenDAO.findByApp(appId)) ?? status(404, ""),
            )
            .post("/rotate", async ({ params: { appId }, user }) => {
              if ((await appDAO.findById(appId))?.platform === "service")
                return status(400, {
                  error: "Service apps have no source maps",
                });
              return sourceMapTokenDAO.rotateForApp(appId, user.id);
            }),
        )
        .delete(
          "/",
          async ({ params: { appId }, projectId, query }) => {
            if (query.purge === "true") await queueAppPurge(projectId, appId);
            await appDAO.delete(appId);
            await invalidate("apps");
            await invalidatePermissions();
            return { success: true };
          },
          { query: arktype({ purge: "'true' | 'false'?" }) },
        )
        .get(
          "/events",
          async ({ params: { appId }, projectId, query }) => ({
            data: (
              await eventsDAO.list({
                cursor: query.cursor,
                limit: query.limit,
                since: query.since,
                until: query.until,
                level: query.level,
                projectId,
                appId,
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
        .get(
          "/events/:eventId",
          async ({ params: { appId, eventId }, projectId }) => {
            const { id, receivedAt, envelopeItems } = await assertFound(
              eventsDAO.findById(eventId, projectId, appId),
            );
            return { id, receivedAt, envelopeItems };
          },
          {
            params: arktype({ appId: "string.uuid", eventId: "string" }),
          },
        )
        .get(
          "/replays/:replayId",
          async ({ params: { appId, replayId }, projectId, query }) => {
            const prefix = replayObjectPrefix(projectId, appId, replayId);
            const cursor = query.cursor;
            if (cursor && !cursor.startsWith(prefix))
              return status(400, { error: "Invalid replay cursor" });
            try {
              const store = objectStore();
              const page = await store.list({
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
                  url: store.presign(entry.key, { expiresIn: URL_TTL_SECONDS }),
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
        ),
  );
