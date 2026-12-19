import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { connectionDAO } from "db/dao/connections";
import { checkJiraAccess } from "../../jira";
import { assertFound, cursorQuery, displayName, idParams } from "../../domain/route-schemas";

const trimmed = arktype("string.trim").to("string > 0");
const siteUrl = arktype("string.trim").to(/^https:\/\/[a-z0-9-]+\.atlassian\.net$/);
const jiraAccess = { siteUrl, email: trimmed, apiToken: trimmed };
const jiraRejected = { error: "Jira did not accept the site, email and token" };

export const connectionRoutes = new Elysia({ prefix: "/settings/connections" })
  .get(
    "/",
    {
      query: cursorQuery,
    },
    ({ query }) => connectionDAO.list(query.cursor, query.limit),
  )
  .post(
    "/",
    {
      body: arktype({ name: displayName, type: "'linear'", apiKey: trimmed }).or({
        name: displayName,
        type: "'jira'",
        ...jiraAccess,
      }),
    },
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
  )
  .post("/jira/check", { body: arktype(jiraAccess) }, async ({ body }) => {
    try {
      await checkJiraAccess(body);
    } catch {
      return status(400, jiraRejected);
    }
  })
  .patch(
    "/:id",
    {
      params: idParams,
      body: arktype({ "name?": displayName, "apiKey?": trimmed }),
    },
    ({ params: { id }, body }) => assertFound(connectionDAO.update(id, body)),
  )
  .put(
    "/:id/jira",
    {
      params: idParams,
      body: arktype(jiraAccess),
    },
    async ({ params: { id }, body }) => {
      const { siteUrl, email, apiToken } = body;
      try {
        await checkJiraAccess({ siteUrl, email, apiToken });
      } catch {
        return status(400, jiraRejected);
      }
      return assertFound(connectionDAO.updateJira(id, body));
    },
  )
  .delete("/:id", { params: idParams }, async ({ params: { id } }) => {
    await connectionDAO.delete(id);
  });
