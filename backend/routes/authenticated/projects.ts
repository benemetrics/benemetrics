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
import { projectTrackerLinkRoutes } from "./project-tracker-link";
import {
  collectRepeatedQuery,
  displayName,
  assertFound,
  idCursorQuery,
  projectDescription,
} from "../../domain/route-schemas";
import { appPlatform } from "shared/apps";

const channelParams = arktype({
  projectId: "string.uuid",
  channelId: "string.uuid",
});

/** The context the project's child route modules receive. */
export type ProjectScoped = Authenticated<{
  project: { id: string; writable: boolean };
}>;

const projectScope = new Elysia<"/:projectId", "local", Authenticated>({
  prefix: "/:projectId",
})
  // Nested routes add their own path params; "+": "ignore" keeps them, since
  // ArkType cannot delete keys from Bun's non-configurable router params.
  .guard({ params: arktype({ "+": "ignore", projectId: "string.uuid" }) })
  .derive(async ({ params: { projectId }, access, request }) => {
    const project = await access.project(projectId);
    // A delete outside the scope is a no-op 200: repeats succeed, and the
    // answer matches a real delete, so it leaks nothing.
    if (!project) return request.method === "DELETE" ? status(200) : status(404, "");
    if (isMutation(request) && !project.writable)
      return status(403, { error: "Write access required" });
    return { project };
  })
  .use(featureFlagRoutes)
  .use(segmentRoutes)
  .use(projectTrackerLinkRoutes)
  .get(
    "/apps",
    {
      query: idCursorQuery,
    },
    ({ params: { projectId: id }, query }) => appDAO.listByProject(id, query),
  )
  .get("/channels", { query: idCursorQuery }, ({ params: { projectId: id }, query }) =>
    alertChannelDAO.list(id, query),
  )
  .post(
    "/channels",
    {
      body: arktype({
        name: displayName,
        connectionId: "string.uuid",
        config: "Record<string, unknown>?",
      }).onUndeclaredKey("reject"),
    },
    ({ params: { projectId: id }, body }) =>
      assertFound(
        alertChannelDAO.create({
          ...body,
          config: body.config ?? {},
          projectId: id,
        }),
      ),
  )
  .get(
    "/channels/:channelId",
    { params: channelParams },
    ({ params: { projectId: id, channelId } }) =>
      assertFound(alertChannelDAO.findInProject(id, channelId)),
  )
  .patch(
    "/channels/:channelId",
    {
      params: channelParams,
      body: arktype({
        "name?": displayName,
        connectionId: "string.uuid?",
        config: "Record<string, unknown>?",
      }).onUndeclaredKey("reject"),
    },
    ({ params: { projectId: id, channelId }, body }) =>
      assertFound(alertChannelDAO.update(id, channelId, body)),
  )
  .delete(
    "/channels/:channelId",
    { params: channelParams },
    async ({ params: { projectId: id, channelId } }) => {
      const blocking = await alertChannelDAO.deleteUnlessSoleTarget(id, channelId);
      if (blocking?.length) {
        return status(409, {
          error: `channel is the only target of rule(s): ${blocking.join(", ")}`,
        });
      }
    },
  )
  .post(
    "/channels/:channelId/test",
    { params: channelParams },
    async ({ params: { projectId: id, channelId } }) => {
      const channel = await assertFound(alertChannelDAO.findForDelivery(id, channelId));
      const base = {
        channelId: channel.id,
        channelName: channel.name,
        type: channel.type,
      };
      try {
        await notifiers[channel.type](buildChannelTestNotification(channel.name), channel.config);
        return { result: { ...base, ok: true } };
      } catch {
        // The detail stays in the server log: echoing upstream status
        // text or connection errors would turn the test endpoint into a
        // port/status oracle for the internal network.
        console.error(`[alerting] test delivery failed for ${channel.type} channel ${channel.id}`);
        return {
          result: { ...base, ok: false, error: "delivery failed" },
        };
      }
    },
  )
  .get("/", async ({ params: { projectId: id }, project }) => ({
    ...(await assertFound(projectDAO.findById(id))),
    canWrite: project.writable,
  }))
  .get("/duplication", ({ params: { projectId: id } }) => assertFound(projectDAO.duplication(id)))
  .get(
    "/events/count",
    { query: arktype({ since: "string.date.iso" }) },
    ({ params: { projectId: id }, query: { since } }) => eventsDAO.countProjectEvents(id, since),
  )
  .get(
    "/releases",
    {
      transform: collectRepeatedQuery,
      query: arktype({
        appIds: arktype("string.uuid | string.uuid[]")
          .pipe((ids) => (Array.isArray(ids) ? ids : [ids]))
          .to("string[] <= 200"),
      }),
    },
    ({ params: { projectId: id }, query: { appIds } }) => eventsDAO.appReleases(id, appIds),
  )
  .patch(
    "/",
    {
      body: arktype({
        "name?": displayName,
        "description?": projectDescription,
      }),
    },
    ({ params: { projectId: id }, body }) => assertFound(projectDAO.update(id, body)),
  )
  .post(
    "/apps",
    {
      body: arktype({
        name: displayName,
        platform: appPlatform,
      }),
    },
    ({ params: { projectId: id }, body }) => assertFound(appDAO.create({ projectId: id, ...body })),
  )
  .delete(
    "/apps/:appId",
    {
      params: arktype({ projectId: "string.uuid", appId: "string.uuid" }),
      query: arktype({ purge: "'true' | 'false'?" }),
    },
    async ({ params: { projectId, appId }, query }) =>
      forgetApps(
        await appDAO.delete(appId, projectId, query.purge === "true" ? purgeDelayMs() : undefined),
      ),
  );

export const projectRoutes = new Elysia<"/projects", "local", Authenticated>({
  prefix: "/projects",
})
  .get(
    "/",
    {
      query: idCursorQuery,
    },
    ({ query, access }) => projectDAO.list(access.scope(query)),
  )
  .use(projectScope);
