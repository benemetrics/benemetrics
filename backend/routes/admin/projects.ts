import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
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
  .post("/", ({ body }) => projectDAO.create(body), {
    body: arktype({
      name: displayName,
      "description?": projectDescription,
    }),
  })
  // Every project, searched by name prefix, for the permission pickers;
  // `source` (a rule or grant) marks the projects it links.
  .get(
    "/search",
    ({ query: { q, ...page } }) => projectDAO.search(q ?? "", page),
    {
      query: arktype({
        "q?": "string <= 200",
        "cursor?": "string.uuid",
        "cursorName?": "string <= 200",
        "limit?": "string.integer.parse",
        "source?": "string.uuid",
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
            await forgetApps(gone);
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
