import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { featureFlagDAO } from "db/dao/feature-flags";
import { issueDAO } from "db/dao/issues";
import { eventsDAO, retentionCutoff } from "clickhouse";
import { invalidate } from "../cache";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { toChannelResponse } from "../alert-channels/helpers";
import { notifiers } from "../alert-channels";
import { buildChannelTestNotification } from "../domain/alerting/notifications";
import {
  assertAccess,
  invalidatePermissions,
  permissions,
  requireAdmin,
} from "../auth";
import {
  displayName,
  assertFound,
  idCursorQuery,
} from "../domain/route-schemas";
import { appPlatform } from "shared/apps";
import { queueAppPurge } from "../domain/app-purge";

const channelType =
  "'email' | 'webhook' | 'slack' | 'rocketchat' | 'pagerduty' | 'opsgenie' | 'msteams' | 'victorops'";
const channelParams = arktype({ id: "string.uuid", channelId: "string.uuid" });

export const projectRoutes = new Elysia({ prefix: "/projects" })
  .resolve(permissions)
  .post(
    "/",
    async ({ body, user }) => {
      requireAdmin(user);
      const project = await projectDAO.create(body);
      await invalidatePermissions();
      return project;
    },
    {
      body: arktype({
        name: displayName,
        description: "string?",
      }),
    },
  )
  .get(
    "/",
    ({ query, perms: { projectIds } }) => projectDAO.list(query, projectIds),
    {
      query: idCursorQuery,
    },
  )
  .group(
    "/:id",
    { params: arktype({ "+": "ignore", id: "string.uuid" }) },
    (project) =>
      project
        .onBeforeHandle(({ params: { id }, perms, request }) => {
          assertAccess(request, id, perms.projectIds, perms.writableProjectIds);
        })
        .get(
          "/apps",
          ({ params: { id }, query }) => appDAO.listByProject(id, query),
          {
            query: idCursorQuery,
          },
        )
        .get(
          "/channels",
          async ({ params: { id }, query }) =>
            (await alertChannelDAO.list(id, query)).map(toChannelResponse),
          { query: idCursorQuery },
        )
        .post(
          "/channels",
          async ({ params: { id }, body }) =>
            toChannelResponse(
              await assertFound(
                alertChannelDAO.create({
                  ...body,
                  config: body.config ?? {},
                  projectId: id,
                }),
              ),
            ),
          {
            body: arktype({
              name: displayName,
              type: channelType,
              config: "Record<string, unknown>?",
            }).onUndeclaredKey("reject"),
          },
        )
        .get(
          "/channels/:channelId",
          async ({ params: { id, channelId } }) =>
            toChannelResponse(
              await assertFound(alertChannelDAO.findInProject(id, channelId)),
            ),
          { params: channelParams },
        )
        .patch(
          "/channels/:channelId",
          async ({ params: { id, channelId }, body }) =>
            toChannelResponse(
              await assertFound(alertChannelDAO.update(id, channelId, body)),
            ),
          {
            params: channelParams,
            body: arktype({
              "name?": displayName,
              type: `${channelType}?`,
              config: "Record<string, unknown>?",
            }).onUndeclaredKey("reject"),
          },
        )
        .delete(
          "/channels/:channelId",
          async ({ params: { id, channelId } }) => {
            await assertFound(alertChannelDAO.findInProject(id, channelId));
            const blocking =
              await alertChannelDAO.deleteUnlessSoleTarget(channelId);
            if (blocking.length > 0) {
              return status(409, {
                error: `channel is the only target of rule(s): ${blocking.join(", ")}`,
              });
            }
            return { success: true };
          },
          { params: channelParams },
        )
        .post(
          "/channels/:channelId/test",
          async ({ params: { id, channelId } }) => {
            const channel = await assertFound(
              alertChannelDAO.findInProject(id, channelId),
            );
            const base = {
              channelId: channel.id,
              channelName: channel.name,
              type: channel.type,
            };
            try {
              await notifiers[channel.type](
                buildChannelTestNotification(channel.name),
                channel.config,
              );
              return { result: { ...base, ok: true } };
            } catch (error) {
              // The detail stays in the server log: echoing upstream status
              // text or connection errors would turn the test endpoint into a
              // port/status oracle for the internal network.
              console.error(
                `[alerting] test delivery failed via ${channel.type} channel "${channel.name}":`,
                error instanceof Error ? error.message : error,
              );
              return {
                result: { ...base, ok: false, error: "delivery failed" },
              };
            }
          },
          { params: channelParams },
        )
        .get("/", async ({ params: { id }, perms }) => ({
          ...(await assertFound(projectDAO.findById(id))),
          canWrite: perms.writableProjectIds.includes(id),
        }))
        .get("/stats", async ({ params: { id } }) => {
          const [flags, openIssues, events] = await Promise.all([
            featureFlagDAO.countByProject(id),
            retentionCutoff().then((cutoff) =>
              issueDAO.countUnresolvedByProject(id, cutoff),
            ),
            eventsDAO.projectStats(id).catch(() => []),
          ]);
          return { flags, openIssues, events };
        })
        .patch(
          "/",
          ({ params: { id }, body }) =>
            assertFound(projectDAO.update(id, body)),
          {
            body: arktype({
              "name?": displayName,
              description: "string?",
            }),
          },
        )
        .delete(
          "/",
          async ({ params: { id }, user, query }) => {
            requireAdmin(user);
            if (query.purge === "true")
              for (const app of await projectDAO.appIds(id))
                await queueAppPurge(id, app.id);
            await projectDAO.delete(id);
            await invalidate("apps");
            await invalidatePermissions();
            return { success: true };
          },
          { query: arktype({ purge: "'true' | 'false'?" }) },
        )
        .post(
          "/duplicate",
          async ({ params: { id }, body, user }) => {
            requireAdmin(user);
            const project = await assertFound(projectDAO.duplicate(id, body));
            await invalidatePermissions();
            return project;
          },
          {
            body: arktype({
              "name?": displayName,
              description: "string?",
            }),
          },
        )
        .post(
          "/apps",
          async ({ params: { id }, body }) => {
            const app = await appDAO.create({ projectId: id, ...body });
            await invalidatePermissions();
            return app;
          },
          {
            body: arktype({
              name: displayName,
              platform: appPlatform,
            }),
          },
        ),
  );
