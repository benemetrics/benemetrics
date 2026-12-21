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
