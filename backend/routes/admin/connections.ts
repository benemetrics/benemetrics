import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { connectionDAO } from "db/dao/connections";
import { checkJiraAccess } from "../../jira";
import { checkLinearAccess } from "../../linear";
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
const linearRejected = { error: "Linear did not accept the key" };

export const connectionRoutes = new Elysia({ prefix: "/settings/connections" })
  .get("/", ({ query }) => connectionDAO.list(query.cursor, query.limit), {
    query: cursorQuery,
  })
  .post(
    "/",
    async ({ body }) => {
      try {
        if (body.type === "jira") {
          const { siteUrl, email, apiToken } = body;
          await checkJiraAccess({ siteUrl, email, apiToken });
        } else await checkLinearAccess(body.apiKey);
      } catch {
        return status(400, body.type === "jira" ? jiraRejected : linearRejected);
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
      }),
    },
  )
  .post(
    "/jira/check",
    async ({ body }) => {
      try {
        await checkJiraAccess(body);
      } catch {
        return status(400, jiraRejected);
      }
    },
    { body: arktype(jiraAccess) },
  )
  .post(
    "/linear/check",
    async ({ body }) => {
      try {
        await checkLinearAccess(body.apiKey);
      } catch {
        return status(400, linearRejected);
      }
    },
    { body: arktype({ apiKey: trimmed }) },
  )
  .patch(
    "/:id",
    async ({ params: { id }, body }) => {
      try {
        if (body.apiKey) await checkLinearAccess(body.apiKey);
      } catch {
        return status(400, linearRejected);
      }
      return assertFound(connectionDAO.update(id, body));
    },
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
      body: arktype(jiraAccess),
    },
  )
  .delete(
    "/:id",
    async ({ params: { id } }) => {
      await connectionDAO.delete(id);
    },
    { params: idParams },
  );
