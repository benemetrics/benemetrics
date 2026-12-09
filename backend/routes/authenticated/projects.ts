import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { eventsDAO } from "clickhouse";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { toChannelResponse } from "../../alert-channels/helpers";
import { notifiers } from "../../alert-channels";
import { buildChannelTestNotification } from "../../domain/alerting/notifications";
import { forgetApps, isMutation } from "../../auth";
import { queueAppDelete } from "../../domain/app-delete";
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
    async ({ params: { projectId: id }, query }) =>
      (await alertChannelDAO.list(id, query)).map(toChannelResponse),
    { query: idCursorQuery },
  )
  .post(
    "/channels",
    async ({ params: { projectId: id }, body }) =>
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
    async ({ params: { projectId: id, channelId } }) =>
      toChannelResponse(
        await assertFound(alertChannelDAO.findInProject(id, channelId)),
      ),
    { params: channelParams },
  )
  .patch(
    "/channels/:channelId",
    async ({ params: { projectId: id, channelId }, body }) =>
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
  .get("/", async ({ params: { projectId: id }, project }) => ({
    ...(await assertFound(projectDAO.findById(id))),
    canWrite: project.writable,
  }))
  // The project's counts, and its events of the last day from ClickHouse
  // (0 when ClickHouse fails). Its apps come a page at a time from
  // /overview/apps.
  .get("/overview", async ({ params: { projectId: id }, project }) => {
    const [row, events] = await Promise.all([
      projectDAO.overview(id),
      eventsDAO.projectEvents([id]).catch(() => []),
    ]);
    return {
      ...(await assertFound(row)),
      canWrite: project.writable,
      events24h: events[0]?.events24h ?? 0,
    };
  })
  // A page of the project's apps, and their latest releases from ClickHouse
  // (empty when it fails), matched to the apps by the browser. After the
  // page: the releases read only its apps.
  .get(
    "/overview/apps",
    async ({ params: { projectId: id }, query }) => {
      const apps = await appDAO.overviews(id, query);
      const releases = await eventsDAO
        .appReleases(
          id,
          apps.map((app) => app.id),
        )
        .catch(() => []);
      return { apps, releases };
    },
    { query: idCursorQuery },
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
  // Queued, then deleted at once: the job deletes the app's issues and
  // source maps a page at a time and, with `purge`, queues its purge.
  // Queued first, so a failed publish changes nothing (500) and a failed
  // delete still leaves the job to delete the app. Under the project, whose
  // access outlives the app, so a repeat with `purge=true` after a plain
  // delete still purges. The job and the purge skip an app of another
  // project.
  .delete(
    "/apps/:appId",
    async ({ params: { projectId, appId }, query }) => {
      await queueAppDelete({
        projectId,
        appId,
        purge: query.purge === "true",
      });
      await forgetApps(await appDAO.delete(appId, projectId));
    },
    {
      params: arktype({ projectId: "string.uuid", appId: "string.uuid" }),
      query: arktype({ purge: "'true' | 'false'?" }),
    },
  );

export const projectRoutes = new Elysia<"/projects", Authenticated>({
  prefix: "/projects",
})
  .get(
    "/",
    ({ query, access }) => projectDAO.list(access.scope(query)),
    { query: idCursorQuery },
  )
  .get(
    "/overview",
    async ({ query, access }) => {
      const projects = await projectDAO.overviews(access.scope(query));
      // Each listed project's events of the last day, matched by the
      // browser; empty when ClickHouse fails.
      const events = await eventsDAO
        .projectEvents(projects.map(({ id }) => id))
        .catch(() => []);
      return { projects, events };
    },
    { query: idCursorQuery },
  )
  .use(projectScope);
