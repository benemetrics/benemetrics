import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
import { forget, keys } from "../../cache";
import { natsStream, TOPICS } from "../../nats";
import type { ProjectDelete } from "../../protocol/project-delete";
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
        // Queued, then unlinked: from the unlink on nobody reaches the
        // project, and the job (consumer.ts) deletes its apps a page at a
        // time, then the project, whatever its size. Queued first, so a
        // failed publish changes nothing and a failed unlink still leaves
        // the job to delete it. A repeat within the duplicate window is
        // dropped by its message id.
        .delete(
          "/",
          async ({ params: { projectId }, query }) => {
            const purge = query.purge === "true";
            await natsStream.publish(
              TOPICS.PROJECT_DELETE,
              JSON.stringify({ projectId, purge } satisfies ProjectDelete),
              { msgID: `project-delete:${projectId}:${purge}` },
            );
            await projectDAO.unlink(projectId);
            await forget(keys.scopes);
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
