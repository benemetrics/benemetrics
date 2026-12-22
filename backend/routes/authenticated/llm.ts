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

const readCursor = async (cursor: string) => {
  const decoded = arktype({ timestamp: "string.date.iso", id: "string" })(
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
      query: { cursor, limit, maxScore, reviewed, sort, ...filter },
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
        ...(sort ? { sort } : {}),
        limit: requested,
        ...(after ? { cursor: after } : {}),
      });
      const data = rows.slice(0, requested);
      const last = data.at(-1);
      return {
        data,
        nextCursor:
          !sort && rows.length > requested && last ? writeCursor(last) : null,
      };
    },
    {
      query: arktype({
        ...filters,
        "cursor?": "string",
        "limit?": "string.integer.parse",
        "sort?": "'cost'",
        "kind?": "string",
        "score?": "string",
        "maxScore?": "string.numeric.parse",
        "reviewed?": "'true' | 'false'",
      }).narrow(
        (query, ctx) =>
          (query.limit === undefined ||
            (query.limit >= 1 && query.limit <= 100) ||
            ctx.mustBe("between 1 and 100")) &&
          (!query.sort || !query.cursor || ctx.mustBe("sent without a sort")) &&
          (query.maxScore === undefined ||
            query.score !== undefined ||
            ctx.mustBe("sent with a score name")),
      ),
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
    "/scores",
    async ({ app, query: { traceIds, cursor, limit } }) => {
      const after = cursor
        ? arktype({ traceId: "string", spanId: "string", name: "string", source: "string" })(
            await Promise.try(() =>
              JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
            ).catch(() => null),
          )
        : undefined;
      if (after instanceof arktype.errors)
        return status(400, { error: "Invalid score cursor" });
      const requested = limit ?? 100;
      const rows = await llmCallsDAO.scores({
        projectId: app.projectId,
        appId: app.id,
        traceIds: [traceIds].flat(),
        limit: requested,
        ...(after && { cursor: after }),
      });
      const data = rows.slice(0, requested);
      const last = data.at(-1);
      return {
        data,
        nextCursor:
          rows.length > requested && last
            ? Buffer.from(
                JSON.stringify({
                  traceId: last.traceId,
                  spanId: last.spanId,
                  name: last.name,
                  source: last.source,
                }),
              ).toString("base64url")
            : null,
      };
    },
    {
      query: arktype({
        traceIds: "string | string[]",
        "cursor?": "string",
        "limit?": "string.integer.parse",
      }).narrow(
        (query, ctx) =>
          ([query.traceIds].flat().length <= 100 &&
            [query.traceIds].flat().every(Boolean) &&
            (query.limit === undefined ||
              (query.limit >= 1 && query.limit <= 100))) ||
          ctx.mustBe("1 to 100 trace ids and a limit between 1 and 100"),
      ),
    },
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
        "flag?": "1 <= string <= 200",
        "groupBy?": "'none' | 'model' | 'feature' | 'release' | 'day' | 'arm'",
      }).narrow(
        (query, ctx) =>
          (query.groupBy === "arm") === (query.flag !== undefined) ||
          ctx.mustBe("sent with a flag exactly when grouped by arm"),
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
