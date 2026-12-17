import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { userSqlDAO } from "clickhouse";
import { keyScope } from "../../auth";

export const queryRoutes = new Elysia({ prefix: "/query" })
  .resolve(async ({ request }) => {
    const scope = await keyScope(request);
    if (!scope) return status(401, { error: "Unauthorized" });
    return { scope };
  })
  .post("/", ({ scope, body: { sql } }) => userSqlDAO.run(scope, sql), {
    body: arktype({ sql: "0 < string <= 8192" }),
  });
