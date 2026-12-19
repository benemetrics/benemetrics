import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
import { forget, keys } from "../../cache";
import { purgeDelayMs } from "../../domain/app-purge";
import { displayName, assertFound, projectDescription } from "../../domain/route-schemas";
import type { Admin } from ".";

export const adminProjectRoutes = new Elysia<"/projects", "local", Admin>({
  prefix: "/projects",
})
  .post(
    "/",
    {
      body: arktype({
        name: displayName,
        "description?": projectDescription,
      }),
    },
    ({ body }) => projectDAO.create(body),
  )
  .get(
    "/search",
    {
      query: arktype({
        "q?": "string <= 200",
        "cursor?": "string.uuid",
        "cursorName?": "string <= 200",
        "limit?": "string.integer.parse",
        "source?": "string.uuid",
      }),
    },
    ({ query: { q, ...page } }) => projectDAO.search(q ?? "", page),
  )
  .group("/:projectId", { params: arktype({ projectId: "string.uuid" }) }, (project) =>
    project
      .delete(
        "/",
        { query: arktype({ purge: "'true' | 'false'?" }) },
        async ({ params: { projectId }, query }) => {
          if (
            await projectDAO.delete(projectId, query.purge === "true" ? purgeDelayMs() : undefined)
          )
            await Promise.all([forget(keys.scopes), forget(keys.flags(projectId))]);
        },
      )
      .post(
        "/duplicate",
        {
          body: arktype({
            "name?": displayName,
            "description?": projectDescription,
          }),
        },
        ({ params: { projectId: sourceId }, body }) =>
          assertFound(projectDAO.duplicate(sourceId, body)),
      ),
  );
