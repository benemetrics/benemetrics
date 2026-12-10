import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { eventsDAO } from "clickhouse";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { notifiers } from "../../alert-channels";
import { buildChannelTestNotification } from "../../domain/alerting/notifications";
import { forgetApps, isMutation } from "../../auth";
import { purgeDelayMs } from "../../domain/app-purge";
import type { Authenticated } from ".";
import { featureFlagRoutes, segmentRoutes } from "./feature-flags";
import {
  displayName,
  assertFound,
  idCursorQuery,
  projectDescription,
} from "../../domain/route-schemas";
import { appPlatform } from "shared/apps";

const channelType =
  "'email' | 'webhook' | 'slack' | 'rocketchat' | 'pagerduty' | 'opsgenie' | 'msteams' | 'victorops'";
const channelParams = arktype({
  projectId: "string.uuid",
  channelId: "string.uuid",
});

/** The context the project's child route modules receive. */
export type ProjectScoped = Authenticated<{
  project: { id: string; writable: boolean };
}>;

const projectScope = new Elysia<"/:projectId", Authenticated>({
  prefix: "/:projectId",
})
  // Nested routes add their own path params; "+": "ignore" keeps them, since
  // ArkType cannot delete keys from Bun's non-configurable router params.
  .guard({ params: arktype({ "+": "ignore", projectId: "string.uuid" }) })
  .resolve(async ({ params: { projectId }, access, request }) => {
    const project = await access.project(projectId);
    // A delete outside the scope is a no-op 200: repeats succeed, and the
    // answer matches a real delete, so it leaks nothing.
    if (!project)
      return request.method === "DELETE" ? status(200) : status(404, "");
    if (isMutation(request) && !project.writable)
      return status(403, { error: "Write access required" });
    return { project };
  })
  .use(featureFlagRoutes)
  .use(segmentRoutes)
  .get(
    "/apps",
    ({ params: { projectId: id }, query }) => appDAO.listByProject(id, query),
    {
      query: idCursorQuery,
    },
  )
  .get(
    "/channels",
    ({ params: { projectId: id }, query }) => alertChannelDAO.list(id, query),
    { query: idCursorQuery },
  )
  .post(
    "/channels",
    ({ params: { projectId: id }, body }) =>
      assertFound(
        alertChannelDAO.create({
          ...body,
          config: body.config ?? {},
          projectId: id,
        }),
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
    ({ params: { projectId: id, channelId } }) =>
      assertFound(alertChannelDAO.findInProject(id, channelId)),
    { params: channelParams },
  )
  .patch(
    "/channels/:channelId",
    ({ params: { projectId: id, channelId }, body }) =>
      assertFound(alertChannelDAO.update(id, channelId, body)),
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
    async ({ params: { projectId: id, channelId } }) => {
      const blocking = await alertChannelDAO.deleteUnlessSoleTarget(
        id,
        channelId,
      );
      if (blocking?.length) {
        return status(409, {
          error: `channel is the only target of rule(s): ${blocking.join(", ")}`,
        });
      }
    },
    { params: channelParams },
  )
  .post(
    "/channels/:channelId/test",
    async ({ params: { projectId: id, channelId } }) => {
      const channel = await assertFound(
        alertChannelDAO.findForDelivery(id, channelId),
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
  .get("/", async ({ params: { projectId: id }, project }) => ({
    ...(await assertFound(projectDAO.findById(id))),
    canWrite: project.writable,
  }))
  // A copy's duplication progress while its job runs (`{ copied,
  // remaining }`); 404 once it is done, or for a project not being copied.
  .get("/duplication", ({ params: { projectId: id } }) =>
    assertFound(projectDAO.duplication(id)),
  )
  // The project's events since `since` (the browser picks it: the last day
  // on the projects pages), counted over the last 24 hours at most.
  .get(
    "/events/count",
    ({ params: { projectId: id }, query: { since } }) =>
      eventsDAO.countProjectEvents(id, since),
    { query: arktype({ since: "string.date.iso" }) },
  )
  // The latest release of each listed app of the project (a page of its
  // apps, at most 200): a row per listed app with events or sessions, its
  // release empty when none carries one.
  .get(
    "/releases",
    ({ params: { projectId: id }, query: { appIds } }) =>
      eventsDAO.appReleases(id, appIds),
    {
      query: arktype({
        appIds: arktype("string.uuid | string.uuid[]")
          .pipe((ids) => (Array.isArray(ids) ? ids : [ids]))
          .to("string[] <= 200"),
      }),
    },
  )
  .patch(
    "/",
    ({ params: { projectId: id }, body }) =>
      assertFound(projectDAO.update(id, body)),
    {
      body: arktype({
        "name?": displayName,
        "description?": projectDescription,
      }),
    },
  )
  .post(
    "/apps",
    ({ params: { projectId: id }, body }) =>
      assertFound(appDAO.create({ projectId: id, ...body })),
    {
      body: arktype({
        name: displayName,
        platform: appPlatform,
      }),
    },
  )
  // Deleted at once, in the statement that queues its job (backend/jobs),
  // which deletes the app's issues and source maps a page at a time, and
  // with `purge` its purge, an hour later. The purge is asked with the
  // delete: a repeat, an unknown id or another project's app deletes
  // nothing, so it queues nothing.
  .delete(
    "/apps/:appId",
    async ({ params: { projectId, appId }, query }) =>
      forgetApps(
        await appDAO.delete(
          appId,
          projectId,
          query.purge === "true" ? purgeDelayMs() : undefined,
        ),
      ),
    {
      params: arktype({ projectId: "string.uuid", appId: "string.uuid" }),
      query: arktype({ purge: "'true' | 'false'?" }),
    },
  );

export const projectRoutes = new Elysia<"/projects", Authenticated>({
  prefix: "/projects",
})
  .get("/", ({ query, access }) => projectDAO.list(access.scope(query)), {
    query: idCursorQuery,
  })
  .use(projectScope);
