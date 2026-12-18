import { chQuery } from "../client";
import { chLimit, descKeyset } from "../cursor";
import { mergeParams, raw, where } from "../params";
import { llmCalls, type LlmCallRow } from "../schema/llm-calls";
import { toIsoTimestamp } from "../time";

interface LlmCallFilter {
  projectId: string;
  appId: string;
  from: string;
  to?: string;
  kind?: string;
  model?: string;
  status?: string;
  userId?: string;
  feature?: string;
  release?: string;
  environment?: string;
}

export type LlmCallListRow = Omit<
  LlmCallRow,
  "projectId" | "appId" | "input" | "output" | "receivedAt"
>;

export type LlmCallDetailRow = Omit<
  LlmCallRow,
  "projectId" | "appId" | "receivedAt"
>;

export type LlmUsageGroup =
  "none" | "model" | "user" | "feature" | "release" | "environment";

export const llmCallsDAO = {
  async list(
    options: LlmCallFilter & {
      limit?: number;
      cursor?: { timestamp: string; id: string };
    },
  ): Promise<LlmCallListRow[]> {
    const limit = chLimit(options.limit);
    const filters = where([
      raw(`projectId = {projectId:String}`, { projectId: options.projectId }),
      raw(`appId = {appId:String}`, { appId: options.appId }),
      raw(`startedAt >= parseDateTime64BestEffort({from:String}, 3)`, {
        from: options.from,
      }),
      options.to
        ? raw(`startedAt <= parseDateTime64BestEffort({to:String}, 3)`, {
            to: options.to,
          })
        : undefined,
      options.kind
        ? raw(`kind = {kind:String}`, { kind: options.kind })
        : undefined,
      ...(
        [
          ["model", options.model],
          ["status", options.status],
          ["userId", options.userId],
          ["feature", options.feature],
          ["release", options.release],
          ["environment", options.environment],
        ] as const
      ).map(([column, value]) =>
        value === undefined
          ? undefined
          : raw(`${column} = {${column}:String}`, { [column]: value }),
      ),
      options.cursor && descKeyset("startedAt", "spanId", options.cursor),
    ]);
    const rows = await chQuery<
      Omit<LlmCallListRow, "inputTokens" | "outputTokens" | "cachedTokens"> & {
        inputTokens: string | number;
        outputTokens: string | number;
        cachedTokens: string | number;
      }
    >(
      raw(
        `SELECT traceId, spanId, parentSpanId, kind, name, model, provider,
                inputTokens, outputTokens, cachedTokens, costUsd, latencyMs,
                status, errorType, userId, sessionId, release, environment,
                feature, flags, startedAt
           FROM ${llmCalls.qualifiedName} FINAL
           ${filters.sql}
          ORDER BY startedAt DESC, spanId DESC
          LIMIT {limit:UInt32}`,
        mergeParams([filters.params, { limit: limit + 1 }]),
      ),
    );
    return rows.map((row) => ({
      ...row,
      inputTokens: Number(row.inputTokens),
      outputTokens: Number(row.outputTokens),
      cachedTokens: Number(row.cachedTokens),
      startedAt: toIsoTimestamp(row.startedAt),
    }));
  },

  async usage(
    options: LlmCallFilter & { groupBy: LlmUsageGroup; limit?: number },
  ) {
    const limit = chLimit(options.limit);
    const group = {
      none: "''",
      model: "model",
      user: "userId",
      feature: "feature",
      release: "release",
      environment: "environment",
    }[options.groupBy];
    const filters = where([
      raw(`projectId = {projectId:String}`, { projectId: options.projectId }),
      raw(`appId = {appId:String}`, { appId: options.appId }),
      raw(`startedAt >= parseDateTime64BestEffort({from:String}, 3)`, {
        from: options.from,
      }),
      options.to
        ? raw(`startedAt <= parseDateTime64BestEffort({to:String}, 3)`, {
            to: options.to,
          })
        : undefined,
      raw(`kind = 'generation'`),
      ...(
        [
          ["model", options.model],
          ["status", options.status],
          ["userId", options.userId],
          ["feature", options.feature],
          ["release", options.release],
          ["environment", options.environment],
        ] as const
      ).map(([column, value]) =>
        value === undefined
          ? undefined
          : raw(`${column} = {${column}:String}`, { [column]: value }),
      ),
    ]);
    const rows = await chQuery<{
      key: string;
      calls: string | number;
      tokensIn: string | number;
      tokensOut: string | number;
      tokensCached: string | number;
      cost: number;
      pricedCalls: string | number;
      errors: string | number;
      p50: number;
      p95: number;
    }>(
      raw(
        `SELECT ${group} AS key,
                count() AS calls,
                sum(inputTokens) AS tokensIn,
                sum(outputTokens) AS tokensOut,
                sum(cachedTokens) AS tokensCached,
                sum(costUsd) AS cost,
                countIf(costUsd IS NOT NULL) AS pricedCalls,
                countIf(status = 'error') AS errors,
                quantile(0.5)(latencyMs) AS p50,
                quantile(0.95)(latencyMs) AS p95
           FROM ${llmCalls.qualifiedName} FINAL
           ${filters.sql}
          GROUP BY key
          ORDER BY calls DESC, key ASC
          LIMIT {limit:UInt32}`,
        mergeParams([filters.params, { limit }]),
      ),
    );
    return rows.map((row) => ({
      key: row.key,
      calls: Number(row.calls),
      inputTokens: Number(row.tokensIn),
      outputTokens: Number(row.tokensOut),
      cachedTokens: Number(row.tokensCached),
      costUsd: Number(row.pricedCalls) > 0 ? Number(row.cost) : null,
      errors: Number(row.errors),
      p50: Number(row.p50),
      p95: Number(row.p95),
    }));
  },

  async trace(
    projectId: string,
    appId: string,
    traceId: string,
  ): Promise<LlmCallDetailRow[]> {
    const rows = await chQuery<
      Omit<
        LlmCallDetailRow,
        "inputTokens" | "outputTokens" | "cachedTokens"
      > & {
        inputTokens: string | number;
        outputTokens: string | number;
        cachedTokens: string | number;
      }
    >(
      raw(
        `SELECT traceId, spanId, parentSpanId, kind, name, model, provider,
                inputTokens, outputTokens, cachedTokens, costUsd, latencyMs,
                status, errorType, userId, sessionId, release, environment,
                feature, flags, input, output, startedAt
           FROM ${llmCalls.qualifiedName} FINAL
          WHERE projectId = {projectId:String}
            AND appId = {appId:String}
            AND traceId = {traceId:String}
          ORDER BY startedAt ASC, spanId ASC
          LIMIT 200`,
        { projectId, appId, traceId },
      ),
    );
    return rows.map((row) => ({
      ...row,
      inputTokens: Number(row.inputTokens),
      outputTokens: Number(row.outputTokens),
      cachedTokens: Number(row.cachedTokens),
      startedAt: toIsoTimestamp(row.startedAt),
    }));
  },
};
