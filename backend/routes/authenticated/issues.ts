import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { issueSuggestionDAO } from "db/dao/ai/suggestions";
import { issueDAO } from "db/dao/issues";
import { connectionDAO } from "db/dao/connections";
import { findJiraTicket } from "../../jira";
import { findLinearTicket } from "../../linear";
import { issueEventsDAO } from "clickhouse";
import { cursorQuery } from "../../domain/route-schemas";
import {
  findIssue,
  issueFiltersSchema,
  listIssues,
  PAGE_SIZE,
} from "../../domain/issues";
import { ISSUE_STATUSES } from "shared/issues";
import type { Authenticated } from ".";
import type { AppScoped } from "./apps";
import { live, TOPICS } from "../../nats";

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
  // The app's live issues: the issue tracker's batches (see `live`).
  .get(
    "/live",
    async function* ({ app, query: { since }, request, server, set }) {
      set.headers["content-type"] = "application/x-ndjson";
      server?.timeout(request, 0);
      yield* live(`${TOPICS.LIVE}.issues.${app.id}`, since, request.signal);
    },
    { query: arktype({ "since?": "string.date.iso" }) },
  )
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
  .get(
    "/:id/histogram",
    async ({ app, params: { id } }) => {
      const issue = await issueDAO.findById(id, app.id);
      if (!issue) return status(404, "");
      return {
        data: await issueEventsDAO.histogram({
          appId: app.id,
          fingerprint: issue.fingerprint,
        }),
      };
    },
    { params: issueParams },
  )
  .get(
    "/:id/suggestion",
    async ({ app, params }) => {
      if (!issueParams.allows(params)) return status(400, "Invalid issue ID");
      return (await issueSuggestionDAO.find(params.id, app.id)) ?? status(404, "");
    },
    { params: issueParams },
  )
  // The suggestion's pieces as the job publishes them (see `live`).
  .get(
    "/:id/suggestion/stream",
    async function* ({ app, params: { id }, query: { since }, request, server, set }) {
      set.headers["content-type"] = "application/x-ndjson";
      server?.timeout(request, 0);
      yield* live(`${TOPICS.LIVE}.suggestions.${app.id}.${id}`, since, request.signal);
    },
    {
      params: issueParams,
      query: arktype({ "since?": "string.date.iso" }),
      beforeHandle: ({ params }) => (issueParams.allows(params) ? undefined : status(400, "Invalid issue ID")),
    },
  )
  .get(
    "/:id/tags/:key",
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
    {
      params: arktype({
        "+": "ignore",
        id: "string.uuid",
        key: "0 < string <= 100",
      }),
      query: arktype({ "limit?": "string.integer.parse" }),
    },
  )
  .get(
    "/:id/ticket",
    async ({ app, params: { id } }) => {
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
    },
    { params: issueParams },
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
      body: arktype({ status: arktype.enumerated(...ISSUE_STATUSES) }),
    },
  );

// The POST folds app authorization into the quota claim. It sits outside
// appsRoutes so a cold scope cache cannot add a separate database query.
const suggestionParams = arktype({ appId: "string.uuid", id: "string.uuid" });

export const issueSuggestionRoutes = new Elysia<"", Authenticated>()
  .post(
    "/apps/:appId/issues/:id/suggestion",
    async ({ params, user }) => {
      if (!user) return status(403, { error: "Forbidden" });
      if (!suggestionParams.allows(params)) return status(400, "Invalid app or issue ID");
      const code = await issueSuggestionDAO.claim(params.id, params.appId, user);
      return status(code, code === 403 ? { error: "Write access required" } : "");
    },
    { params: suggestionParams },
  );
