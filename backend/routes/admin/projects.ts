import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import { projectDAO } from "db/dao/projects";
import { forget, keys } from "../../cache";
import { natsStream, TOPICS } from "../../nats";
import type { ProjectDelete } from "../../protocol/project-delete";
import type { ProjectDuplicate } from "../../protocol/project-duplicate";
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
        // Deleted at once, with its flags, segments, channels and links;
        // then the job (consumer.ts) deletes the apps left behind, and their
        // issues, a page at a time, whatever their number. A failed publish
        // leaves dead apps (no read reaches them) and a 500: a repeat
        // deletes nothing and publishes again. A repeat within the
        // duplicate window is dropped by its message id.
        .delete(
          "/",
          async ({ params: { projectId }, query }) => {
            const purge = query.purge === "true";
            await projectDAO.delete(projectId);
            await forget(keys.scopes);
            await natsStream.publish(
              TOPICS.PROJECT_DELETE,
              JSON.stringify({ projectId, purge } satisfies ProjectDelete),
              { msgID: `project-delete:${projectId}:${purge}` },
            );
          },
          { query: arktype({ purge: "'true' | 'false'?" }) },
        )
        // The copy at once, its apps by the job (consumer.ts), a page at a
        // time, whatever their number. A failed publish answers 500 and
        // leaves the copy without apps, for the admin to delete.
        .post(
          "/duplicate",
          async ({ params: { projectId: sourceId }, body }) => {
            const project = await assertFound(
              projectDAO.duplicate(sourceId, body),
            );
            await natsStream.publish(
              TOPICS.PROJECT_DUPLICATE,
              JSON.stringify({
                sourceId,
                projectId: project.id,
              } satisfies ProjectDuplicate),
              { msgID: `project-duplicate:${project.id}` },
            );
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
