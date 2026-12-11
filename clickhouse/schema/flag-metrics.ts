import {
  chFloat64,
  chMaterializedView,
  chNatsTable,
  chString,
  chTable,
} from "./table";

// Conversions reach ClickHouse through NATS like metrics: /track batches
// them onto the subject, and the engine table + view move them into the
// store. Tracking never waits on ClickHouse.
export const natsFlagMetrics = chNatsTable(
  "nats_flag_metrics",
  {
    projectId: chString("projectId"),
    flagId: chString("flagId"),
    measurementVersion: chString("measurementVersion"),
    variantKey: chString("variantKey"),
    userId: chString("userId"),
    metricName: chString("metricName"),
    value: chFloat64("value"),
  },
  {
    consumer: "clickhouse-flag-metrics",
    subject: "benemetrics.flags.metrics",
  },
);

// One row per user per arm and metric once merged: the key has no time, so
// repeated track calls collapse. A conversion is a distinct user, so reads
// count distinct users, which covers rows not merged yet.
export const flagMetrics = chTable(
  "benemetrics_flag_metrics",
  {
    projectId: chString("projectId"),
    flagId: chString("flagId"),
    measurementVersion: chString("measurementVersion"),
    variantKey: chString("variantKey"),
    userId: chString("userId"),
    metricName: chString("metricName"),
    value: chFloat64("value"),
  },
  {
    engine: "ReplacingMergeTree()",
    orderBy: ["projectId", "flagId", "measurementVersion", "metricName", "variantKey", "userId"],
    settings:
      "index_granularity = 8192, fsync_after_insert = 1, fsync_part_directory = 1",
  },
);

export const flagMetricsMv = chMaterializedView(
  "benemetrics_flag_metrics_mv",
  flagMetrics,
  `SELECT ${flagMetrics.selectList} FROM ${natsFlagMetrics.qualifiedName}`,
);

export type FlagMetricEvent = typeof flagMetrics.$inferInsert;
