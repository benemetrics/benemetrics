import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { appQueryKeyDAO } from "db/dao/app-query-keys";
import { userSqlDAO } from "clickhouse";
import { cached, keys } from "../../cache";

export const queryRoutes = new Elysia({ prefix: "/query" })
  .resolve(async ({ request }) => {
    const key = request.headers
      .get("authorization")
      ?.match(/^ApiKey\s+(\S+)$/i)?.[1];
    const tokenHash = key && Bun.SHA256.hash(key, "hex");
    const scope =
      tokenHash &&
      (
        await cached(keys.apps.byQueryKey(tokenHash), {
          scope: () => appQueryKeyDAO.authenticate(tokenHash),
        })
      ).scope;
    if (!scope) return status(401, { error: "Unauthorized" });
    return { scope };
  })
  .post("/", ({ scope, body: { sql } }) => userSqlDAO.run(scope, sql), {
    body: arktype({ sql: "0 < string <= 8192" }),
  });
