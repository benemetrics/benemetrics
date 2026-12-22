import { migration as legacyEventsShape } from "./0001_legacy_events_shape";
import { migration as createStores } from "./0000_create_stores";
import { migration as engineTables } from "./0002_engine_tables";
import { migration as eventsMv } from "./0003_events_mv";
import { migration as metricsTags } from "./0005_metrics_tags";
import { migration as eventsTtl } from "./0006_events_ttl";
import { migration as dropIssueEvents } from "./0007_drop_issue_events";
import { migration as issueEvents } from "./0008_issue_events";
import { migration as eventsRelease } from "./0009_events_release";
import { migration as flagMetrics } from "./0010_flag_metrics";
import { migration as flagExposures } from "./0011_flag_exposures";
import { migration as metricsAppKey } from "./0012_metrics_app_key";
import { migration as eventsLevel } from "./0013_events_level";
import { migration as flagTablesNats } from "./0014_flag_tables_nats";
import { migration as flagMeasurementVersions } from "./0017_flag_measurement_versions";
import { migration as eventsAppKey } from "./0018_events_app_key";
import { migration as releaseUniqProjections } from "./0019_release_uniq_projections";
import { migration as issueFirstReleaseProjection } from "./0020_issue_first_release_projection";
import { migration as llmCalls } from "./0021_llm_calls";
import { migration as llmScores } from "./0022_llm_scores";
import { migration as llmHourly } from "./0023_llm_hourly";
import { migration as issueStats } from "./0024_issue_stats";
import { migration as releaseListProjections } from "./0016_release_list_projections";
import { migration as releaseProjections } from "./0015_release_projections";

// The ClickHouse schema, in the order the migrations apply.
export const CLICKHOUSE_MIGRATIONS = [
  createStores,
  legacyEventsShape,
  engineTables,
  eventsMv,
  metricsTags,
  eventsTtl,
  dropIssueEvents,
  issueEvents,
  eventsRelease,
  flagMetrics,
  flagExposures,
  metricsAppKey,
  eventsLevel,
  flagTablesNats,
  releaseProjections,
  releaseListProjections,
  flagMeasurementVersions,
  eventsAppKey,
  releaseUniqProjections,
  issueFirstReleaseProjection,
  llmCalls,
  llmScores,
  llmHourly,
  issueStats,
];

export { readEventsInterval } from "./ttl";
export type { ClickHouseMigration } from "./types";
export type { MigrationDb } from "./db";
