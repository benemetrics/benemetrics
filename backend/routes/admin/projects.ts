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
        // Marked inactive, with its links removed, in the statement that
        // queues its job (backend/jobs), which deletes its flags, segments,
        // channels and apps, whatever their number, then the project, and
        // with `purge` its purge, an hour later. The purge is asked with the
        // delete: a repeat changes nothing, so it queues nothing and forgets
        // nothing. Forgetting its flag config stops OFREP serving it at once.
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
        // The copy at once, in the statement that queues its job
        // (backend/jobs), which copies its apps a page at a time, whatever
        // their number.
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
