import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { featureFlagDAO } from "db/dao/feature-flags";
import { issueDAO } from "db/dao/issues";
import { eventsDAO } from "clickhouse";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { toChannelResponse } from "../alert-channels/helpers";
import { notifiers } from "../alert-channels";
import { buildChannelTestNotification } from "../domain/alerting/notifications";
import { assertAccess, forgetApps, permissions, requireAdmin } from "../auth";
import {
  displayName,
  assertFound,
  idCursorQuery,
} from "../domain/route-schemas";
import { appPlatform } from "shared/apps";
import { queueAppPurge } from "../domain/app-purge";
import { addApps, removeApps } from "./apps";

const channelType =
  "'email' | 'webhook' | 'slack' | 'rocketchat' | 'pagerduty' | 'opsgenie' | 'msteams' | 'victorops'";
const channelParams = arktype({ id: "string.uuid", channelId: "string.uuid" });

export const projectRoutes = new Elysia({ prefix: "/projects" })
  .resolve(permissions)
  .post(
    "/",
    async ({ body, user }) => {
      requireAdmin(user);
      return projectDAO.create(body);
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
    ({ query, perms }) =>
      projectDAO.list(query, perms ? Object.keys(perms) : undefined),
    {
      query: idCursorQuery,
    },
  )
  .group(
    "/:id",
    { params: arktype({ "+": "ignore", id: "string.uuid" }) },
    (project) =>
      project
        .onBeforeHandle(({ params: { id }, perms, request }) =>
          assertAccess({ request, perms, projectId: id }),
        )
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
          canWrite: perms?.[id] ?? true,
        }))
        .get("/stats", async ({ params: { id } }) => {
          const [flags, openIssues, events] = await Promise.all([
            featureFlagDAO.countByProject(id),
            issueDAO.countUnresolvedByProject(id),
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
            const gone = await projectDAO.delete(id);
            if (query.purge === "true")
              for (const app of gone) await queueAppPurge(id, app.id);
            await Promise.all([
              forgetApps(gone),
              removeApps(gone.map(({ id }) => id)),
            ]);
            return { success: true };
          },
          { query: arktype({ purge: "'true' | 'false'?" }) },
        )
        .post(
          "/duplicate",
          async ({ params: { id }, body, user }) => {
            requireAdmin(user);
            const { project, copies } = await assertFound(
              projectDAO.duplicate(id, body),
            );
            await addApps(copies);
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
            await addApps([app]);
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
