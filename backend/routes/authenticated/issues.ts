import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { issueDAO } from "db/dao/issues";
import { issueEventsDAO } from "clickhouse";
import { cursorQuery } from "../../domain/route-schemas";
import {
  findIssue,
  issueFiltersSchema,
  listIssues,
  PAGE_SIZE,
} from "../../domain/issues";
import type { AppScoped } from "./apps";

// "+": "ignore" keeps the parent's appId: ArkType cannot delete keys from
// Bun's non-configurable router params.
const issueParams = arktype({ "+": "ignore", id: "string.uuid" });

export const issueRoutes = new Elysia<"/issues", AppScoped>({
  prefix: "/issues",
})
  .get("/", ({ app, query }) => listIssues(app.id, query), {
    query: issueFiltersSchema,
  })
  .get("/counts", ({ app }) => issueDAO.countByStatus(app.id))
  .get(
    "/:id",
    async ({ app, params: { id } }) =>
      (await findIssue(app.id, id)) ?? status(404, ""),
    { params: issueParams },
  )
  .get(
    "/:id/events",
    async ({ app, params: { id }, query }) => {
      const issue = await issueDAO.findById(id, app.id);
      if (!issue) return status(404, "");
      return {
        data: await issueEventsDAO.timeline({
          appId: app.id,
          fingerprint: issue.fingerprint,
          cursor: query.cursor,
          limit: query.limit ?? PAGE_SIZE,
        }),
      };
    },
    { params: issueParams, query: cursorQuery },
  )
  .patch(
    "/:id",
    async ({ app, params: { id }, body }) =>
      (await issueDAO.update(id, app.id, {
        status: body.status,
        resolvedAt:
          body.status === "resolved" ? new Date().toISOString() : null,
      })) ?? status(404, ""),
    {
      params: issueParams,
      body: arktype({ status: "'unresolved' | 'resolved' | 'ignored'" }),
    },
  );
