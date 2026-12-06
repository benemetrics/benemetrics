import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
import { forget, keys } from "../../cache";
import { forgetApps } from "../../auth";
import {
  displayName,
  assertFound,
  projectDescription,
} from "../../domain/route-schemas";
import { queueAppPurge } from "../../domain/app-purge";
import type { Admin } from ".";

export const adminProjectRoutes = new Elysia<"/projects", Admin>({
  prefix: "/projects",
})
  .post(
    "/",
    async ({ body }) => {
      const project = await projectDAO.create(body);
      await forget(keys.scopes);
      return project;
    },
    {
      body: arktype({
        name: displayName,
        "description?": projectDescription,
      }),
    },
  )
  .group(
    "/:projectId",
    { params: arktype({ projectId: "string.uuid" }) },
    (project) =>
      project
        .delete(
          "/",
          async ({ params: { projectId }, query }) => {
            const gone = await projectDAO.delete(
              projectId,
              (gone) =>
                query.purge === "true" &&
                Promise.all(
                  gone.map((app) => queueAppPurge(projectId, app.id)),
                ),
            );
            await Promise.all([forgetApps(gone), forget(keys.scopes)]);
          },
          { query: arktype({ purge: "'true' | 'false'?" }) },
        )
        .post(
          "/duplicate",
          async ({ params: { projectId }, body }) => {
            const project = await assertFound(
              projectDAO.duplicate(projectId, body),
            );
            await forget(keys.scopes);
            return project;
          },
          {
            body: arktype({
              "name?": displayName,
              "description?": projectDescription,
            }),
          },
        ),
  );
