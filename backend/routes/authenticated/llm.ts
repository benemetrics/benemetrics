import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { llmCallsDAO } from "clickhouse";
import type { AppScoped } from "./apps";

const filters = {
  from: "string.date.iso",
  "to?": "string.date.iso",
  "model?": "string",
  "status?": "string",
  "userId?": "string",
  "feature?": "string",
  "release?": "string",
  "environment?": "string",
} as const;

const callCursor = arktype({
  timestamp: "string.date.iso",
  id: "string",
});

export const llmRoutes = new Elysia<"/llm", AppScoped>({ prefix: "/llm" })
  .get(
    "/calls",
    async ({ app, query: { cursor, limit, ...filter } }) => {
      let after: typeof callCursor.infer | undefined;
      if (cursor) {
        const decoded = callCursor(
          await Promise.try(() =>
            JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
          ).catch(() => null),
        );
        if (decoded instanceof arktype.errors)
          return status(400, { error: "Invalid call cursor" });
        after = decoded;
      }
      const requested = limit ?? 20;
      const rows = await llmCallsDAO.list({
        projectId: app.projectId,
        appId: app.id,
        ...filter,
        limit: requested,
        ...(after ? { cursor: after } : {}),
      });
      const data = rows.slice(0, requested);
      const last = data.at(-1);
      return {
        data,
        nextCursor:
          rows.length > requested && last
            ? Buffer.from(
                JSON.stringify({ timestamp: last.startedAt, id: last.spanId }),
              ).toString("base64url")
            : null,
      };
    },
    {
      query: arktype({
        ...filters,
        "kind?": "string",
        "cursor?": "string",
        "limit?": "string.integer.parse",
      }).narrow(
        (query, ctx) =>
          query.limit === undefined ||
          (query.limit >= 1 && query.limit <= 100) ||
          ctx.mustBe("between 1 and 100"),
      ),
    },
  )
  .get(
    "/usage",
    async ({ app, query: { groupBy, ...filter } }) => ({
      data: await llmCallsDAO.usage({
        projectId: app.projectId,
        appId: app.id,
        ...filter,
        groupBy: groupBy ?? "none",
      }),
    }),
    {
      query: arktype({
        ...filters,
        "groupBy?":
          "'none' | 'model' | 'user' | 'feature' | 'release' | 'environment'",
      }),
    },
  )
  .get(
    "/traces/:traceId",
    async ({ app, params: { traceId } }) => {
      const data = await llmCallsDAO.trace(app.projectId, app.id, traceId);
      return data.length > 0 ? { data } : status(404, "");
    },
    {
      params: arktype({
        "+": "ignore",
        appId: "string.uuid",
        traceId: "string",
      }),
    },
  );
