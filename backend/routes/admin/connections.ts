import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { connectionDAO } from "db/dao/connections";
import {
  assertFound,
  cursorQuery,
  displayName,
  idParams,
} from "../../domain/route-schemas";

const apiKey = arktype("string.trim").to("string > 0");

export const connectionRoutes = new Elysia({ prefix: "/settings/connections" })
  .get("/", ({ query }) => connectionDAO.list(query.cursor, query.limit), {
    query: cursorQuery,
  })
  .post(
    "/",
    async ({ body }) =>
      (await connectionDAO.create(body)) ??
      status(409, { error: "A Linear connection already exists" }),
    { body: arktype({ name: displayName, apiKey }) },
  )
  .patch(
    "/:id",
    ({ params: { id }, body }) => assertFound(connectionDAO.update(id, body)),
    {
      params: idParams,
      body: arktype({ "name?": displayName, "apiKey?": apiKey }),
    },
  )
  .delete(
    "/:id",
    async ({ params: { id } }) => {
      await connectionDAO.delete(id);
    },
    { params: idParams },
  );
