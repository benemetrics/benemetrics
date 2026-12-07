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
    ({ body }) => projectDAO.create(body),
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
          ({ params: { projectId }, body }) =>
            assertFound(projectDAO.duplicate(projectId, body)),
          {
            body: arktype({
              "name?": displayName,
              "description?": projectDescription,
            }),
          },
        ),
  );
