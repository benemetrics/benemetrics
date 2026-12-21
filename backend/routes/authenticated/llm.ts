import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { llmCallsDAO } from "clickhouse";
import { scoreBody, scoreRow } from "../../domain/llm-scores";
import { metrics } from "../../nats";
import { TOPICS } from "../../topics";
import type { AppScoped } from "./apps";

const filters = {
  from: "string.date.iso",
  "to?": "string.date.iso",
  "model?": "string",
  "status?": "string",
  "userId?": "string",
  "feature?": "string",
  "source?": "string",
  "release?": "string",
  "environment?": "string",
} as const;

const callCursor = arktype({
  timestamp: "string.date.iso",
  id: "string",
});

const pageQuery = {
  "cursor?": "string",
  "limit?": "string.integer.parse",
} as const;

const pageLimit = (
  query: { limit?: number },
  ctx: { mustBe: (m: string) => false },
) =>
  query.limit === undefined ||
  (query.limit >= 1 && query.limit <= 100) ||
  ctx.mustBe("between 1 and 100");

const readCursor = async (cursor: string) => {
  const decoded = callCursor(
    await Promise.try(() =>
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    ).catch(() => null),
  );
  return decoded instanceof arktype.errors ? null : decoded;
};

const writeCursor = (last: { startedAt: string; spanId: string }) =>
  Buffer.from(
    JSON.stringify({ timestamp: last.startedAt, id: last.spanId }),
  ).toString("base64url");

export const llmRoutes = new Elysia<"/llm", AppScoped>({ prefix: "/llm" })
  .get(
    "/calls",
    async ({
      app,
      query: { cursor, limit, maxScore, reviewed, ...filter },
    }) => {
      const after = cursor ? await readCursor(cursor) : undefined;
      if (after === null) return status(400, { error: "Invalid call cursor" });
      const requested = limit ?? 20;
      const rows = await llmCallsDAO.list({
        projectId: app.projectId,
        appId: app.id,
        ...filter,
        ...(maxScore === undefined ? {} : { maxScore }),
        ...(reviewed === undefined ? {} : { reviewed: reviewed === "true" }),
        limit: requested,
        ...(after ? { cursor: after } : {}),
      });
      const data = rows.slice(0, requested);
      const last = data.at(-1);
      return {
        data,
        nextCursor: rows.length > requested && last ? writeCursor(last) : null,
      };
    },
    {
      query: arktype({
        ...filters,
        ...pageQuery,
        "kind?": "string",
        "score?": "string",
        "maxScore?": "string.numeric.parse",
        "reviewed?": "'true' | 'false'",
      }).narrow(
        (query, ctx) =>
          pageLimit(query, ctx) &&
          (query.maxScore === undefined ||
            query.score !== undefined ||
            ctx.mustBe("sent with a score name")),
      ),
    },
  )
  .get(
    "/inbox",
    async ({ app, query: { cursor, limit, lowScore, ...window } }) => {
      const after = cursor ? await readCursor(cursor) : undefined;
      if (after === null) return status(400, { error: "Invalid call cursor" });
      const requested = limit ?? 20;
      const rows = await llmCallsDAO.inbox({
        projectId: app.projectId,
        appId: app.id,
        ...window,
        lowScore: lowScore ?? 0,
        ...(limit === undefined ? {} : { limit }),
        ...(after ? { cursor: after } : {}),
      });
      const data = rows.slice(0, requested);
      const last = data.at(-1);
      return {
        data,
        nextCursor: rows.length > requested && last ? writeCursor(last) : null,
      };
    },
    {
      query: arktype({
        from: "string.date.iso",
        "to?": "string.date.iso",
        "lowScore?": "string.numeric.parse",
        ...pageQuery,
      }).narrow(pageLimit),
    },
  )
  .post(
    "/scores",
    async ({ app, body }) => {
      await metrics.push(TOPICS.LLM_SCORES, [
        scoreRow(body, "human", {
          projectId: app.projectId,
          appId: app.id,
          receivedAt: new Date().toISOString(),
        }),
      ]);
    },
    { body: scoreBody.omit("source").onUndeclaredKey("reject") },
  )
  .get(
    "/flags/:flagKey/arms",
    async ({ app, params: { flagKey }, query }) => ({
      data: await llmCallsDAO.arms({
        projectId: app.projectId,
        appId: app.id,
        ...query,
        flag: flagKey,
      }),
    }),
    {
      params: arktype({
        "+": "ignore",
        appId: "string.uuid",
        flagKey: "1 <= string <= 200",
      }),
      query: arktype({
        from: "string.date.iso",
        "to?": "string.date.iso",
      }),
    },
  )
  .get(
    "/scores/usage",
    async ({ app, query: { groupBy, ...filter } }) => ({
      data: await llmCallsDAO.scoreUsage({
        projectId: app.projectId,
        appId: app.id,
        ...filter,
        groupBy: groupBy ?? "none",
        limit: 100,
      }),
    }),
    {
      query: arktype({
        from: "string.date.iso",
        "to?": "string.date.iso",
        "groupBy?": "'none' | 'model' | 'feature' | 'release' | 'day'",
      }),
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
          "'none' | 'model' | 'user' | 'feature' | 'source' | 'release' | 'environment' | 'hour' | 'day'",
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
