import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
import { forget, keys } from "../../cache";
import { purgeDelayMs } from "../../domain/app-purge";
import {
  displayName,
  assertFound,
  projectDescription,
} from "../../domain/route-schemas";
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
            if (
              await projectDAO.delete(
                projectId,
                query.purge === "true" ? purgeDelayMs() : undefined,
              )
            )
              await Promise.all([
                forget(keys.scopes),
                forget(keys.flags(projectId)),
              ]);
          },
          { query: arktype({ purge: "'true' | 'false'?" }) },
        )
        .post(
          "/duplicate",
          ({ params: { projectId: sourceId }, body }) =>
            assertFound(projectDAO.duplicate(sourceId, body)),
          {
            body: arktype({
              "name?": displayName,
              "description?": projectDescription,
            }),
          },
        ),
  );
