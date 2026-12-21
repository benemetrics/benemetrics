import {
  chDateTime64,
  chFloat64,
  chMap,
  chMaterializedView,
  chNatsTable,
  chNullableFloat64,
  chString,
  chTable,
  chUInt64,
  column,
  quoteIdentifier,
} from "./table";

const shared = {
  projectId: chString("projectId"),
  appId: chString("appId"),
  traceId: chString("traceId"),
  spanId: chString("spanId"),
  parentSpanId: chString("parentSpanId"),
  kind: chString("kind"),
  name: chString("name"),
  model: chString("model"),
  provider: chString("provider"),
  inputTokens: chUInt64("inputTokens"),
  outputTokens: chUInt64("outputTokens"),
  cachedTokens: chUInt64("cachedTokens"),
  reasoningTokens: chUInt64("reasoningTokens"),
  costUsd: chNullableFloat64("costUsd"),
  latencyMs: chFloat64("latencyMs"),
  status: chString("status"),
  errorType: chString("errorType"),
  userId: chString("userId"),
  sessionId: chString("sessionId"),
  release: chString("release"),
  environment: chString("environment"),
  feature: chString("feature"),
  source: chString("source"),
  finishReason: chString("finishReason"),
  flags: chMap("flags"),
  input: chString("input"),
  output: chString("output"),
};

export const natsLlmCalls = chNatsTable(
  "nats_llm_calls",
  {
    ...shared,
    startedAt: chString("startedAt"),
    receivedAt: chString("receivedAt"),
  },
  { consumer: "clickhouse-llm-calls", subject: "benemetrics.llm.calls" },
);

export const llmCalls = chTable(
  "benemetrics_llm_calls",
  {
    ...shared,
    startedAt: chDateTime64("startedAt"),
    receivedAt: chDateTime64("receivedAt"),
  },
  {
    engine: "ReplacingMergeTree()",
    partitionBy: "toYYYYMMDD(`startedAt`)",
    orderBy: ["projectId", "appId", "startedAt", "traceId", "spanId"],
    indexes: ["INDEX trace_id_bloom `traceId` TYPE bloom_filter(0.01) GRANULARITY 4"],
    ttl: true,
    settings:
      "index_granularity = 8192, fsync_after_insert = 1, fsync_part_directory = 1, ttl_only_drop_parts = 1, do_not_merge_across_partitions_select_final = 1",
  },
);

const payload = Object.values(shared)
  .map((entry) => quoteIdentifier(entry.name))
  .join(", ");

export const llmCallsMv = chMaterializedView(
  "benemetrics_llm_calls_mv",
  llmCalls,
  `
  SELECT ${payload},
         assumeNotNull(parsed_startedAt) AS startedAt,
         assumeNotNull(parsed_receivedAt) AS receivedAt
  FROM (
    SELECT ${payload},
           parseDateTime64BestEffortOrNull(startedAt, 3) AS parsed_startedAt,
           parseDateTime64BestEffortOrNull(receivedAt, 3) AS parsed_receivedAt
    FROM ${natsLlmCalls.qualifiedName}
  )
  WHERE parsed_startedAt IS NOT NULL AND parsed_receivedAt IS NOT NULL
`,
);

export type LlmCallRow = typeof llmCalls.$inferSelect;

const sum = (type: string) => `SimpleAggregateFunction(sum, ${type})`;

export const llmHourly = chTable(
  "benemetrics_llm_hourly",
  {
    projectId: chString("projectId"),
    appId: chString("appId"),
    hour: column<string>("hour", "DateTime"),
    model: chString("model"),
    feature: chString("feature"),
    source: chString("source"),
    release: chString("release"),
    environment: chString("environment"),
    status: chString("status"),
    calls: column<number>("calls", sum("UInt64")),
    inputTokens: column<number>("inputTokens", sum("UInt64")),
    outputTokens: column<number>("outputTokens", sum("UInt64")),
    cachedTokens: column<number>("cachedTokens", sum("UInt64")),
    reasoningTokens: column<number>("reasoningTokens", sum("UInt64")),
    costUsd: column<number>("costUsd", sum("Float64")),
    pricedCalls: column<number>("pricedCalls", sum("UInt64")),
    errors: column<number>("errors", sum("UInt64")),
    latencyState: column<string>(
      "latencyState",
      "AggregateFunction(quantilesTiming(0.5, 0.95), Float64)",
    ),
    receivedAt: column<string>(
      "receivedAt",
      "SimpleAggregateFunction(max, DateTime64(3))",
    ),
  },
  {
    engine: "AggregatingMergeTree()",
    orderBy: [
      "projectId",
      "appId",
      "hour",
      "model",
      "feature",
      "source",
      "release",
      "environment",
      "status",
    ],
    ttl: true,
    settings: "index_granularity = 8192",
  },
);

export const llmHourlySelect = (source: string) => `
  SELECT projectId, appId, toStartOfHour(startedAt) AS hour,
         model, feature, source, release, environment, status,
         count() AS calls,
         sum(inputTokens) AS inputTokens,
         sum(outputTokens) AS outputTokens,
         sum(cachedTokens) AS cachedTokens,
         sum(reasoningTokens) AS reasoningTokens,
         ifNull(sum(costUsd), 0) AS costUsd,
         countIf(costUsd IS NOT NULL) AS pricedCalls,
         countIf(status = 'error') AS errors,
         quantilesTimingState(0.5, 0.95)(latencyMs) AS latencyState,
         max(receivedAt) AS receivedAt
  FROM ${source}
  WHERE kind = 'generation'
  GROUP BY projectId, appId, hour, model, feature, source, release, environment, status
  SETTINGS prefer_column_name_to_alias = 1
`;

export const llmHourlyMv = chMaterializedView(
  "benemetrics_llm_hourly_mv",
  llmHourly,
  llmHourlySelect(llmCalls.qualifiedName),
);
