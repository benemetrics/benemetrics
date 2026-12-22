import { chCommand, chQuery } from "../client";
import { chLimit, descKeyset, MAX_LIMIT } from "../cursor";
import { mergeParams, raw, where } from "../params";
import {
  llmCalls,
  llmHourly,
  llmHourlySelect,
  type LlmCallRow,
} from "../schema/llm-calls";
import { llmScores } from "../schema/llm-scores";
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
  source?: string;
  release?: string;
  environment?: string;
}

export interface LlmScore {
  name: string;
  source: string;
  value: number | null;
  label: string;
  comment: string;
}

export type LlmCallListRow = Omit<
  LlmCallRow,
  "projectId" | "appId" | "input" | "output" | "receivedAt"
> & { scores: LlmScore[] };

export type LlmCallDetailRow = Omit<
  LlmCallRow,
  "projectId" | "appId" | "receivedAt"
> & { scores: LlmScore[] };

export type LlmScoreGroup = "none" | "model" | "feature" | "release" | "day";

type ScoreTuple = [string, string, number | null, string, string];

export type LlmUsageGroup =
  | "none"
  | "model"
  | "user"
  | "feature"
  | "source"
  | "release"
  | "environment"
  | "hour"
  | "day";

export const llmCallsDAO = {
  async list(
    options: LlmCallFilter & {
      score?: string;
      maxScore?: number;
      reviewed?: boolean;
      sort?: "cost";
      limit?: number;
      cursor?: { timestamp: string; id: string };
    },
  ): Promise<LlmCallListRow[]> {
    const limit = chLimit(options.limit);
    const conditions = [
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
          ["source", options.source],
          ["release", options.release],
          ["environment", options.environment],
        ] as const
      ).map(([column, value]) =>
        value === undefined
          ? undefined
          : raw(`${column} = {${column}:String}`, { [column]: value }),
      ),
      options.sort === "cost" ? raw(`kind = 'generation' AND costUsd IS NOT NULL`) : undefined,
      options.cursor && descKeyset("startedAt", "spanId", options.cursor),
    ];
    const scorePredicates = [
      options.score === undefined
        ? undefined
        : options.maxScore === undefined
          ? raw(
              `(traceId, spanId) IN (SELECT traceId, spanId FROM ${llmScores.qualifiedName} FINAL
                WHERE projectId = {projectId:String} AND appId = {appId:String} AND name = {score:String})`,
              { score: options.score },
            )
          : raw(
              `(traceId, spanId) IN (SELECT traceId, spanId FROM ${llmScores.qualifiedName} FINAL
                WHERE projectId = {projectId:String} AND appId = {appId:String} AND name = {score:String}
                  AND ifNull(value <= {maxScore:Float64}, 0))`,
              { score: options.score, maxScore: options.maxScore },
            ),
      options.reviewed === undefined
        ? undefined
        : raw(
            `(traceId, spanId) ${options.reviewed ? "" : "NOT "}IN (SELECT traceId, spanId FROM ${llmScores.qualifiedName} FINAL
              WHERE projectId = {projectId:String} AND appId = {appId:String} AND source = 'human')`,
          ),
    ];
    const filters = where([...conditions, ...scorePredicates]);
    const order =
      options.sort === "cost"
        ? "costUsd DESC, spanId DESC"
        : "startedAt DESC, spanId DESC";
    const rows = await chQuery<
      Omit<
        LlmCallListRow,
        "inputTokens" | "outputTokens" | "cachedTokens" | "reasoningTokens" | "scores"
      > & {
        inputTokens: string | number;
        outputTokens: string | number;
        cachedTokens: string | number;
        reasoningTokens: string | number;
        scores: ScoreTuple[];
      }
    >(
      raw(
        `WITH page AS (
           SELECT traceId, spanId, parentSpanId, kind, name, model, provider,
                  inputTokens, outputTokens, cachedTokens, reasoningTokens, costUsd, latencyMs,
                  status, errorType, userId, sessionId, release, environment,
                  feature, source, finishReason, flags, startedAt
             FROM ${llmCalls.qualifiedName} FINAL
             ${filters.sql}
            ORDER BY ${order}
            LIMIT {limit:UInt32}
         )
         SELECT page.*, scores
           FROM page
           LEFT JOIN (
             SELECT traceId AS scoredTrace, spanId AS scoredSpan,
                    groupArray(tuple(name, source, value, label, comment)) AS scores
               FROM ${llmScores.qualifiedName} FINAL
              WHERE projectId = {projectId:String} AND appId = {appId:String}
                AND traceId IN (SELECT traceId FROM page)
              GROUP BY traceId, spanId
           ) AS scored ON traceId = scoredTrace AND spanId = scoredSpan
          ORDER BY ${order}`,
        mergeParams([filters.params, { limit: limit + 1 }]),
      ),
    );
    return rows.map((row) => ({
      ...row,
      inputTokens: Number(row.inputTokens),
      outputTokens: Number(row.outputTokens),
      cachedTokens: Number(row.cachedTokens),
      reasoningTokens: Number(row.reasoningTokens),
      startedAt: toIsoTimestamp(row.startedAt),
      scores: row.scores.map(([name, source, value, label, comment]) => ({
        name,
        source,
        value: value === null ? null : Number(value),
        label,
        comment,
      })),
    }));
  },

  async reconcileHourly(since: string): Promise<void> {
    await chCommand(
      raw(
        `INSERT INTO ${llmHourly.qualifiedName} (${llmHourly.insertColumnList})
         ${llmHourlySelect(`AND (projectId, appId, toStartOfHour(startedAt)) IN (
           SELECT projectId, appId, toStartOfHour(startedAt)
             FROM ${llmCalls.qualifiedName}
            WHERE kind = 'generation'
              AND receivedAt >= parseDateTime64BestEffort({since:String}, 3))`)}`,
        { since },
      ),
    );
  },

  async usage(
    options: LlmCallFilter & { groupBy: LlmUsageGroup; limit?: number },
  ) {
    const limit =
      options.groupBy === "hour" || options.groupBy === "day"
        ? 200
        : chLimit(options.groupBy === "release" ? MAX_LIMIT : options.limit);
    const rolled =
      options.groupBy !== "user" &&
      options.userId === undefined &&
      Date.parse(options.to ?? new Date().toISOString()) -
        Date.parse(options.from) >
        2 * 86_400_000;
    const time = rolled ? "hour" : "startedAt";
    const group = {
      none: "''",
      model: "model",
      user: "userId",
      feature: "feature",
      source: "source",
      release: "release",
      environment: "environment",
      hour: `formatDateTime(toStartOfHour(${time}), '%Y-%m-%dT%H:00:00Z', 'UTC')`,
      day: `toString(toDate(${time}, 'UTC'))`,
    }[options.groupBy];
    const filters = where([
      raw(`projectId = {projectId:String}`, { projectId: options.projectId }),
      raw(`appId = {appId:String}`, { appId: options.appId }),
      raw(
        `${time} >= ${rolled ? "toStartOfHour(parseDateTime64BestEffort({from:String}, 3))" : "parseDateTime64BestEffort({from:String}, 3)"}`,
        { from: options.from },
      ),
      options.to
        ? raw(`${time} <= parseDateTime64BestEffort({to:String}, 3)`, {
            to: options.to,
          })
        : undefined,
      rolled ? undefined : raw(`kind = 'generation'`),
      ...(
        [
          ["model", options.model],
          ["status", options.status],
          ["userId", options.userId],
          ["feature", options.feature],
          ["source", options.source],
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
      tokensReasoning: string | number;
      cost: number;
      pricedCalls: string | number;
      errors: string | number;
      p50: number;
      p95: number;
      firstSeen: string;
      lastSeen: string;
    }>(
      raw(
        `SELECT ${group} AS key,
                min(${time}) AS firstSeen,
                max(${time}) AS lastSeen,
                ${
                  rolled
                    ? `sum(calls) AS calls,
                sum(inputTokens) AS tokensIn,
                sum(outputTokens) AS tokensOut,
                sum(cachedTokens) AS tokensCached,
                sum(reasoningTokens) AS tokensReasoning,
                sum(costUsd) AS cost,
                sum(pricedCalls) AS pricedCalls,
                sum(errors) AS errors,
                quantilesDDMerge(0.01, 0.5, 0.95)(latencyState) AS latency,
                latency[1] AS p50,
                latency[2] AS p95`
                    : `count() AS calls,
                sum(inputTokens) AS tokensIn,
                sum(outputTokens) AS tokensOut,
                sum(cachedTokens) AS tokensCached,
                sum(reasoningTokens) AS tokensReasoning,
                sum(costUsd) AS cost,
                countIf(costUsd IS NOT NULL) AS pricedCalls,
                countIf(status = 'error') AS errors,
                quantile(0.5)(latencyMs) AS p50,
                quantile(0.95)(latencyMs) AS p95`
                }
           FROM ${rolled ? llmHourly.qualifiedName : llmCalls.qualifiedName} FINAL
           ${filters.sql}
          GROUP BY key
          ORDER BY ${options.groupBy === "hour" || options.groupBy === "day" ? "key DESC" : options.groupBy === "release" ? "lastSeen DESC, key ASC" : "calls DESC, key ASC"}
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
      reasoningTokens: Number(row.tokensReasoning),
      costUsd: Number(row.pricedCalls) > 0 ? Number(row.cost) : null,
      errors: Number(row.errors),
      p50: Number(row.p50),
      p95: Number(row.p95),
      firstSeen: toIsoTimestamp(row.firstSeen),
      lastSeen: toIsoTimestamp(row.lastSeen),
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
        "inputTokens" | "outputTokens" | "cachedTokens" | "reasoningTokens" | "scores"
      > & {
        inputTokens: string | number;
        outputTokens: string | number;
        cachedTokens: string | number;
        reasoningTokens: string | number;
        scores: ScoreTuple[];
      }
    >(
      raw(
        `SELECT traceId, spanId, parentSpanId, kind, name, model, provider,
                inputTokens, outputTokens, cachedTokens, reasoningTokens, costUsd, latencyMs,
                status, errorType, userId, sessionId, release, environment,
                feature, source, finishReason, flags, input, output, startedAt, scores
           FROM ${llmCalls.qualifiedName} FINAL
           LEFT JOIN (
             SELECT spanId AS scoredSpan,
                    groupArray(tuple(name, source, value, label, comment)) AS scores
               FROM ${llmScores.qualifiedName} FINAL
              WHERE projectId = {projectId:String} AND appId = {appId:String}
                AND traceId = {traceId:String}
              GROUP BY spanId
           ) AS scored ON spanId = scoredSpan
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
      reasoningTokens: Number(row.reasoningTokens),
      startedAt: toIsoTimestamp(row.startedAt),
      scores: row.scores.map(([name, source, value, label, comment]) => ({
        name,
        source,
        value: value === null ? null : Number(value),
        label,
        comment,
      })),
    }));
  },

  async scoreUsage(options: {
    projectId: string;
    appId: string;
    from: string;
    to?: string;
    groupBy: LlmScoreGroup;
    limit?: number;
  }) {
    const limit = options.groupBy === "day" ? 200 : chLimit(options.limit);
    const group = {
      none: "''",
      model: "model",
      feature: "feature",
      release: "release",
      day: "toString(toDate(startedAt, 'UTC'))",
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
    ]);
    const rows = await chQuery<{
      key: string;
      name: string;
      total: string | number;
      numeric: string | number;
      mean: number | null;
    }>(
      raw(
        `SELECT key, name,
                count() AS total,
                countIf(value IS NOT NULL) AS numeric,
                avg(value) AS mean
           FROM (
             SELECT ${group} AS key, scoreName AS name, scoreValue AS value, startedAt
               FROM (
                 SELECT traceId AS scoredTrace, spanId AS scoredSpan,
                        name AS scoreName, value AS scoreValue
                   FROM ${llmScores.qualifiedName} FINAL
                  WHERE projectId = {projectId:String} AND appId = {appId:String}
                    AND traceId IN (
                      SELECT traceId FROM ${llmCalls.qualifiedName}
                       WHERE projectId = {projectId:String} AND appId = {appId:String}
                         AND startedAt >= parseDateTime64BestEffort({from:String}, 3)
                         ${options.to ? "AND startedAt <= parseDateTime64BestEffort({to:String}, 3)" : ""}
                    )
               ) AS scored
               INNER JOIN (
                 SELECT traceId, spanId, model, feature, release, startedAt
                   FROM ${llmCalls.qualifiedName} FINAL
                   ${filters.sql}
               ) AS calls ON scoredTrace = traceId AND scoredSpan = spanId
           )
          GROUP BY key, name
          ORDER BY max(startedAt) DESC, key DESC, name ASC
          LIMIT {limit:UInt32}`,
        mergeParams([filters.params, { limit }]),
      ),
    );
    return rows.map((row) => ({
      key: row.key,
      name: row.name,
      scores: Number(row.total),
      numeric: Number(row.numeric),
      mean: row.mean === null ? null : Number(row.mean),
    }));
  },

  async arms(options: {
    projectId: string;
    appId: string;
    from: string;
    to?: string;
    flag: string;
  }) {
    const filters = where([
      raw(`projectId = {projectId:String} AND appId = {appId:String}`, {
        projectId: options.projectId,
        appId: options.appId,
      }),
      raw(`kind = 'generation'`),
      raw(`mapContains(flags, {flag:String})`, { flag: options.flag }),
      raw(`startedAt >= parseDateTime64BestEffort({from:String}, 3)`, {
        from: options.from,
      }),
      options.to
        ? raw(`startedAt <= parseDateTime64BestEffort({to:String}, 3)`, {
            to: options.to,
          })
        : undefined,
    ]);
    const rows = await chQuery<{
      arm: string;
      calls: string | number;
      traces: string | number;
      errors: string | number;
      tokensIn: string | number;
      tokensOut: string | number;
      cost: number;
      pricedCalls: string | number;
      p95: number;
      scores: [string, number | null, string | number][];
    }>(
      raw(
        `SELECT arm, calls, traces, errors, tokensIn, tokensOut, cost, pricedCalls,
                p95, scores
           FROM (
             SELECT flags[{flag:String}] AS arm,
                    count() AS calls,
                    uniqExact(traceId) AS traces,
                    countIf(status = 'error') AS errors,
                    sum(inputTokens) AS tokensIn,
                    sum(outputTokens) AS tokensOut,
                    sum(costUsd) AS cost,
                    countIf(costUsd IS NOT NULL) AS pricedCalls,
                    quantile(0.95)(latencyMs) AS p95
               FROM ${llmCalls.qualifiedName} FINAL
               ${filters.sql}
              GROUP BY arm
           ) AS armed
           LEFT JOIN (
             SELECT scoredArm,
                    groupArraySorted(100)(tuple(scoreName, scoreMean, scoreCount)) AS scores
               FROM (
                 SELECT scoredArm, scoreName,
                        avg(scoreValue) AS scoreMean,
                        countIf(scoreValue IS NOT NULL) AS scoreCount
                   FROM (
                     SELECT traceId AS scoredTrace, spanId AS scoredSpan,
                            name AS scoreName, value AS scoreValue
                       FROM ${llmScores.qualifiedName} FINAL
                      WHERE projectId = {projectId:String} AND appId = {appId:String}
                        AND traceId IN (SELECT traceId FROM ${llmCalls.qualifiedName} ${filters.sql})
                   ) AS scored
                   INNER JOIN (
                     SELECT traceId, spanId, flags[{flag:String}] AS scoredArm
                       FROM ${llmCalls.qualifiedName} FINAL
                       ${filters.sql}
                   ) AS calls ON scoredTrace = traceId AND scoredSpan = spanId
                  GROUP BY scoredArm, scoreName
               )
              GROUP BY scoredArm
           ) AS arm_scores ON arm = scoredArm
          ORDER BY calls DESC, arm ASC
          LIMIT 100`,
        filters.params,
      ),
    );
    return rows.map((row) => ({
      arm: row.arm,
      calls: Number(row.calls),
      traces: Number(row.traces),
      errors: Number(row.errors),
      inputTokens: Number(row.tokensIn),
      outputTokens: Number(row.tokensOut),
      costUsd: Number(row.pricedCalls) > 0 ? Number(row.cost) : null,
      p95: Number(row.p95),
      scores: row.scores.map(([name, mean, count]) => ({
        name,
        mean: mean === null ? null : Number(mean),
        count: Number(count),
      })),
    }));
  },
};
