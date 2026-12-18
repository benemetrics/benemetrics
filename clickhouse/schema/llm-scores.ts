import {
  chDateTime64,
  chMaterializedView,
  chNatsTable,
  chNullableFloat64,
  chString,
  chTable,
  quoteIdentifier,
} from "./table";

const shared = {
  projectId: chString("projectId"),
  appId: chString("appId"),
  traceId: chString("traceId"),
  spanId: chString("spanId"),
  name: chString("name"),
  source: chString("source"),
  value: chNullableFloat64("value"),
  label: chString("label"),
  comment: chString("comment"),
};

export const natsLlmScores = chNatsTable(
  "nats_llm_scores",
  { ...shared, receivedAt: chString("receivedAt") },
  { consumer: "clickhouse-llm-scores", subject: "benemetrics.llm.scores" },
);

export const llmScores = chTable(
  "benemetrics_llm_scores",
  { ...shared, receivedAt: chDateTime64("receivedAt") },
  {
    engine: "ReplacingMergeTree(receivedAt)",
    orderBy: ["projectId", "appId", "traceId", "spanId", "name", "source"],
    ttl: true,
    settings:
      "index_granularity = 8192, fsync_after_insert = 1, fsync_part_directory = 1",
  },
);

const payload = Object.values(shared)
  .map((entry) => quoteIdentifier(entry.name))
  .join(", ");

export const llmScoresMv = chMaterializedView(
  "benemetrics_llm_scores_mv",
  llmScores,
  `
  SELECT ${payload}, assumeNotNull(parsed_receivedAt) AS receivedAt
  FROM (
    SELECT ${payload},
           parseDateTime64BestEffortOrNull(receivedAt, 3) AS parsed_receivedAt
    FROM ${natsLlmScores.qualifiedName}
  )
  WHERE parsed_receivedAt IS NOT NULL
`,
);

export type LlmScoreRow = typeof llmScores.$inferSelect;
