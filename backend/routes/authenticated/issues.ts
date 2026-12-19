import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { issueDAO } from "db/dao/issues";
import { connectionDAO } from "db/dao/connections";
import { findJiraTicket } from "../../jira";
import { findLinearTicket } from "../../linear";
import { issueEventsDAO } from "clickhouse";
import { collectRepeatedQuery, cursorQuery } from "../../domain/route-schemas";
import { findIssue, issueFiltersSchema, listIssues, PAGE_SIZE } from "../../domain/issues";
import { ISSUE_STATUSES } from "shared/issues";
import type { AppScoped } from "./apps";
import { live, TOPICS } from "../../nats";

// "+": "ignore" keeps the parent's appId: ArkType cannot delete keys from
// Bun's non-configurable router params.
const issueParams = arktype({ "+": "ignore", id: "string.uuid" });

export const issueRoutes = new Elysia<"/issues", "local", AppScoped>({
  prefix: "/issues",
})
  .get(
    "/",
    {
      transform: collectRepeatedQuery,
      query: issueFiltersSchema,
    },
    ({ app, query }) => listIssues(app.id, query),
  )
  .get("/counts", ({ app }) => issueDAO.countByStatus(app.id))
  // The app's live issues: the issue tracker's batches (see `live`).
  .get(
    "/live",
    { query: arktype({ "since?": "string.date.iso" }) },
    async function* ({ app, query: { since }, request, server, set }) {
      set.headers["content-type"] = "application/x-ndjson";
      server?.timeout(request, 0);
      yield* live(`${TOPICS.LIVE}.issues.${app.id}`, since, request.signal);
    },
  )
  .get(
    "/:id",
    { params: issueParams },
    async ({ app, params: { id } }) => (await findIssue(app.id, id)) ?? status(404, ""),
  )
  .get(
    "/:id/events",
    { params: issueParams, query: cursorQuery },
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
  )
  .get("/:id/histogram", { params: issueParams }, async ({ app, params: { id } }) => {
    const issue = await issueDAO.findById(id, app.id);
    if (!issue) return status(404, "");
    return {
      data: await issueEventsDAO.histogram({
        appId: app.id,
        fingerprint: issue.fingerprint,
      }),
    };
  })
  .get(
    "/:id/tags/:key",
    {
      params: arktype({
        "+": "ignore",
        id: "string.uuid",
        key: "0 < string <= 100",
      }),
      query: arktype({ "limit?": "string.integer.parse" }),
    },
    async ({ app, params: { id, key }, query }) => {
      const issue = await issueDAO.findById(id, app.id);
      if (!issue) return status(404, "");
      return {
        data: await issueEventsDAO.tagBreakdown({
          appId: app.id,
          fingerprint: issue.fingerprint,
          key,
          limit: query.limit,
        }),
      };
    },
  )
  .get("/:id/ticket", { params: issueParams }, async ({ app, params: { id } }) => {
    let name = "tracker";
    try {
      const tracker = await connectionDAO.trackerForIssue(app.id, id);
      if (!tracker) return status(404, "");
      name = tracker.type;
      const ticket =
        tracker.type === "jira"
          ? await findJiraTicket(
              { siteUrl: tracker.siteUrl, email: tracker.email, apiToken: tracker.apiToken },
              id,
            )
          : await findLinearTicket(tracker.apiKey, id);
      return ticket ?? status(404, "");
    } catch (error) {
      console.error(
        `[${name}] lookup failed for issue ${id}: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return status(502, "");
    }
  })
  .patch(
    "/:id",
    {
      params: issueParams,
      body: arktype({ status: arktype.enumerated(...ISSUE_STATUSES) }),
    },
    async ({ app, params: { id }, body }) =>
      (await issueDAO.update(id, app.id, {
        status: body.status,
        resolvedAt: body.status === "resolved" ? new Date().toISOString() : null,
      })) ?? status(404, ""),
  );
