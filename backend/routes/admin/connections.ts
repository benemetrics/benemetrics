import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { connectionDAO } from "db/dao/connections";
import { checkJiraAccess, listJiraIssueTypes, listJiraProjects } from "../../jira";
import {
  assertFound,
  cursorQuery,
  displayName,
  idParams,
} from "../../domain/route-schemas";

const trimmed = arktype("string.trim").to("string > 0");
const siteUrl = arktype("string.trim").to(/^https:\/\/[a-z0-9-]+\.atlassian\.net$/);
const jiraAccess = { siteUrl, email: trimmed, apiToken: trimmed };
const jiraRejected = { error: "Jira did not accept the site, email and token" };

export const connectionRoutes = new Elysia({ prefix: "/settings/connections" })
  .get("/", ({ query }) => connectionDAO.list(query.cursor, query.limit), {
    query: cursorQuery,
  })
  .post(
    "/",
    async ({ body }) => {
      if (body.type === "jira") {
        const { siteUrl, email, apiToken } = body;
        try {
          await checkJiraAccess({ siteUrl, email, apiToken });
        } catch {
          return status(400, jiraRejected);
        }
      }
      return (
        (await connectionDAO.create(body)) ??
        status(409, { error: "A tracker is already connected" })
      );
    },
    {
      body: arktype({ name: displayName, type: "'linear'", apiKey: trimmed }).or({
        name: displayName,
        type: "'jira'",
        ...jiraAccess,
        projectId: trimmed,
        projectKey: trimmed,
        issueTypeId: trimmed,
      }),
    },
  )
  .post(
    "/jira/projects",
    async ({ body }) => listJiraProjects(body).catch(() => status(400, jiraRejected)),
    { body: arktype(jiraAccess) },
  )
  .post(
    "/jira/issue-types",
    async ({ body: { projectId, ...access } }) =>
      listJiraIssueTypes(access, projectId).catch(() => status(400, jiraRejected)),
    { body: arktype({ ...jiraAccess, projectId: trimmed }) },
  )
  .patch(
    "/:id",
    ({ params: { id }, body }) => assertFound(connectionDAO.update(id, body)),
    {
      params: idParams,
      body: arktype({ "name?": displayName, "apiKey?": trimmed }),
    },
  )
  .put(
    "/:id/jira",
    async ({ params: { id }, body }) => {
      const { siteUrl, email, apiToken } = body;
      try {
        await checkJiraAccess({ siteUrl, email, apiToken });
      } catch {
        return status(400, jiraRejected);
      }
      return assertFound(connectionDAO.updateJira(id, body));
    },
    {
      params: idParams,
      body: arktype({ ...jiraAccess, projectId: trimmed, projectKey: trimmed, issueTypeId: trimmed }),
    },
  )
  .delete(
    "/:id",
    async ({ params: { id } }) => {
      await connectionDAO.delete(id);
    },
    { params: idParams },
  );
