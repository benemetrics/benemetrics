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
    indexes: [
      "INDEX trace_id_bloom `traceId` TYPE bloom_filter(0.01) GRANULARITY 4",
      "INDEX received_minmax `receivedAt` TYPE minmax GRANULARITY 1",
    ],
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
    calls: chUInt64("calls"),
    inputTokens: chUInt64("inputTokens"),
    outputTokens: chUInt64("outputTokens"),
    cachedTokens: chUInt64("cachedTokens"),
    reasoningTokens: chUInt64("reasoningTokens"),
    costUsd: chFloat64("costUsd"),
    pricedCalls: chUInt64("pricedCalls"),
    errors: chUInt64("errors"),
    latencyState: column<string>(
      "latencyState",
      "AggregateFunction(quantilesTiming(0.5, 0.95), Float64)",
    ),
    receivedAt: chDateTime64("receivedAt"),
    version: chDateTime64("version"),
  },
  {
    engine: "ReplacingMergeTree(`version`)",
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

// The generations of `condition`'s hours, counted from the calls with their
// duplicates collapsed; `version` makes a newer count replace an older one.
export const llmHourlySelect = (condition: string) => `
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
         max(receivedAt) AS receivedAt,
         now64(3) AS version
  FROM ${llmCalls.qualifiedName} FINAL
  WHERE kind = 'generation' ${condition}
  GROUP BY projectId, appId, hour, model, feature, source, release, environment, status
  SETTINGS prefer_column_name_to_alias = 1
`;
