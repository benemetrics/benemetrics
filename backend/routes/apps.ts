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
import {
  objectStore,
  replayObjectPrefix,
  convertSpanToTransaction,
} from "../domain/ingest";
import {
  parseStoredEnvelope,
  normalizeTransactionPayload,
} from "../domain/envelope";
import { isDisallowedLiteral } from "../domain/egress";
import { checkLogRegex } from "shared/log-pipeline";
import { invalidateLogPipeline } from "../cache";
import {
  assertInScope,
  assertWritable,
  invalidatePermissions,
  isMutation,
  withPermissions,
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
  appId: string,
): Promise<void> {
  if (channelIds.length === 0) return;
  const { projectId } = await assertFound(appDAO.findById(appId));
  const unique = [...new Set(channelIds)];
  const found = new Set(
    (await alertChannelDAO.findExistingIds(projectId, unique)).map(
      (channel) => channel.id,
    ),
  );
  const unknown = unique.filter((id) => !found.has(id));
  if (unknown.length > 0) {
    throw status(400, {
      error: `unknown alert channel ids for this project: ${unknown.join(", ")}`,
    });
  }
}

// Log and scrape setup exist only for service apps (see `appServices`).
async function serviceApp(appId: string) {
  const app = await assertFound(appDAO.findById(appId));
  if (app.platform !== "service")
    throw status(400, { error: "Only service apps have log and scrape setup" });
  return app;
}

export const appsRoutes = new Elysia({ prefix: "/apps" })
  .use(withPermissions)
  .group(
    "/:appId",
    {
      // Nested routes add their own path params; "+": "ignore" keeps them, since
      // ArkType cannot delete keys from Bun's non-configurable router params.
      params: arktype({ "+": "ignore", appId: "string.uuid" }),
    },
    (app) =>
      app
        .onBeforeHandle(({ params: { appId }, perms, request }) => {
          assertInScope(appId, perms.appIds);
          if (isMutation(request)) assertWritable(appId, perms.writableAppIds);
        })
        // Each platform's own state sits under its key: `service` holds the
        // log and scrape setup of a service app, and is null for the others.
        .get("/", async ({ params: { appId } }) => {
          const app = await assertFound(appDAO.findById(appId));
          return {
            ...app,
            service:
              app.platform === "service"
                ? ((await appServiceDAO.find(appId)) ?? {
                    logConfig: null,
                    scrapeConfig: null,
                  })
                : null,
          };
        })
        .patch(
          "/",
          ({ params: { appId }, body }) =>
            assertFound(appDAO.update(appId, body)),
          // The platform is fixed at creation: it decides which tabs, configs
          // and ingest paths the app has, so a change is rejected, not stripped.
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
          async ({ params: { appId }, body }) => {
            const { channelIds = [], ...rule } = body;
            await assertChannelsInProject(channelIds, appId);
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
          async ({ params: { appId, ruleId }, body }) => {
            await assertFound(alertRuleDAO.findInApp(appId, ruleId));
            const { channelIds, ...patch } = body;
            if (channelIds) await assertChannelsInProject(channelIds, appId);
            // The merge runs against the locked row inside `updateMerged`, so
            // concurrent PATCHes merge onto the latest state instead of
            // clobbering each other.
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
          async ({ params: { appId }, query }) => {
            const { projectId } = await assertFound(appDAO.findById(appId));
            return metricsDAO.listMeasurements({
              projectId,
              appId,
              cursor: query.cursor,
              limit: query.limit,
            });
          },
          {
            query: cursorQuery,
          },
        )
        // The projectId lets the event-store reads use its primary key.
        .get("/releases", async ({ params: { appId } }) => {
          const { projectId } = await assertFound(appDAO.findById(appId));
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
          const { previousPublicKey, ...rotated } = await assertFound(
            appDAO.rotatePublicKey(appId),
          );
          await invalidateLogPipeline(previousPublicKey);
          return rotated;
        })
        .put(
          "/log-config",
          async ({ params: { appId }, body: logConfig }) => {
            const app = await serviceApp(appId);
            // Reject a pattern the ingest engine cannot compile at save time,
            // not on every line. An empty one means the default pattern.
            if (logConfig.format === "regex" && logConfig.regex !== "") {
              const problem = checkLogRegex(logConfig.regex);
              if (problem) return status(400, { error: problem });
            }
            const saved = await appServiceDAO.set(appId, { logConfig });
            await invalidateLogPipeline(app.publicKey);
            return saved;
          },
          { body: logConfigSchema },
        )
        .put(
          "/scrape-config",
          async ({ params: { appId }, body: scrapeConfig }) => {
            await serviceApp(appId);
            // Sync literal check only (no DNS at save time): deny-listed IP
            // literals fail fast here; hostnames get the full resolving check
            // on every scrape.
            if (isDisallowedLiteral(scrapeConfig.url))
              return status(400, {
                error: "Scrape URLs must not target disallowed addresses",
              });
            return appServiceDAO.set(appId, { scrapeConfig });
          },
          { body: scrapeConfigSchema },
        )
        .delete("/scrape-config", async ({ params: { appId } }) => {
          await serviceApp(appId);
          return appServiceDAO.set(appId, { scrapeConfig: null });
        })
        .group("/source-map-token", (token) =>
          token
            .onBeforeHandle(({ user }) => requireAdmin(user))
            .get(
              "",
              async ({ params: { appId } }) =>
                (await sourceMapTokenDAO.findByApp(appId)) ?? status(404, ""),
            )
            .post("/rotate", async ({ params: { appId }, user }) => {
              const app = await assertFound(appDAO.findById(appId));
              // Service apps send logs and metrics, never minified code.
              if (app.platform === "service")
                return status(400, {
                  error: "Service apps have no source maps",
                });
              return sourceMapTokenDAO.rotateForApp(appId, user.id);
            }),
        )
        .delete(
          "/",
          async ({ params: { appId }, query }) => {
            // Without `purge`, the stored events, metrics and replays stay
            // (unreachable) until retention expires them.
            if (query.purge === "true") {
              const { projectId } = await assertFound(appDAO.findById(appId));
              await queueAppPurge(projectId, appId);
            }
            const deleted = await assertFound(appDAO.delete(appId));
            await invalidateLogPipeline(deleted.publicKey);
            await invalidatePermissions();
            return { success: true };
          },
          { query: arktype({ purge: "'true' | 'false'?" }) },
        )
        .get(
          "/events",
          async ({ params: { appId }, query }) => {
            const { projectId } = await assertFound(appDAO.findById(appId));
            return {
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
              ).map((stored) => {
                const items = (parseStoredEnvelope(stored)?.items ?? []).map(
                  (item) =>
                    item.header.type === "span"
                      ? convertSpanToTransaction(item.header, item.payload)
                      : item,
                );
                const pick = (...types: string[]) =>
                  items.find((item) => types.includes(item.header.type));
                const event = pick("event");
                const transaction = pick("transaction");
                return {
                  id: stored.id,
                  receivedAt: stored.receivedAt,
                  itemTypes: items.map((item) => item.header.type),
                  event: event
                    ? normalizeTransactionPayload(event.payload)
                    : null,
                  transaction: transaction
                    ? normalizeTransactionPayload(transaction.payload)
                    : null,
                  feedback: pick("feedback", "user_feedback")?.payload ?? null,
                };
              }),
            };
          },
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
          async ({ params: { appId, eventId } }) => {
            const { projectId } = await assertFound(appDAO.findById(appId));
            const stored = await assertFound(
              eventsDAO.findById(eventId, projectId, appId),
            );
            const parsed = await assertFound(parseStoredEnvelope(stored));
            const eventItem = parsed.items.find(
              (item) =>
                item.header.type === "event" ||
                item.header.type === "transaction",
            );
            const feedbackItem = parsed.items.find(
              (item) =>
                item.header.type === "feedback" ||
                item.header.type === "user_feedback",
            );
            if (!eventItem && feedbackItem) return feedbackItem.payload;
            const raw = eventItem?.payload || parsed.items[0]?.payload || {};
            return eventItem?.payload ? normalizeTransactionPayload(raw) : raw;
          },
          {
            params: arktype({ appId: "string.uuid", eventId: "string" }),
          },
        )
        .get(
          "/replays/:replayId",
          async ({ params: { appId, replayId }, query }) => {
            // The prefix comes from the scope-checked app row, never from the
            // request, so a replay id can only address this app's segments.
            const { projectId } = await assertFound(appDAO.findById(appId));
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
