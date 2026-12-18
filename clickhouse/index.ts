export { closeClickHouse, isClickHouseCircuitOpen } from "./client";
export { initClickHouse } from "./migrations/runner";

export { eventsDAO } from "./dao/events";
export { issueEventsDAO } from "./dao/issues";
export type { IssueListRow } from "./dao/issues";
export { releaseEventsDAO } from "./dao/releases";
export { metricsDAO } from "./dao/metrics";
export { llmCallsDAO } from "./dao/llm-calls";
export type {
  LlmCallDetailRow,
  LlmCallListRow,
  LlmInboxReason,
  LlmInboxRow,
  LlmScore,
  LlmScoreGroup,
  LlmUsageGroup,
} from "./dao/llm-calls";
export type { MetricSample } from "./schema/metrics";
export { retentionCutoff, retentionDAO } from "./dao/retention";

export type { TtlUnit } from "./schema/table";
