import { chDateTime64, chFloat64, chString, chTable } from "./table";

export const flagMetrics = chTable(
  "benemetrics_flag_metrics",
  {
    projectId: chString("projectId"),
    flagId: chString("flagId"),
    variantKey: chString("variantKey"),
    userId: chString("userId"),
    metricName: chString("metricName"),
    value: chFloat64("value"),
    recordedAt: chDateTime64("recordedAt"),
  },
  {
    engine: "ReplacingMergeTree()",
    orderBy: [
      "projectId",
      "flagId",
      "metricName",
      "recordedAt",
      "variantKey",
      "userId",
    ],
    settings:
      "index_granularity = 8192, fsync_after_insert = 1, fsync_part_directory = 1",
  },
);

export interface FlagMetricEvent {
  projectId: string;
  flagId: string;
  variantKey: string;
  userId: string;
  metricName: string;
  value: number;
  recordedAt: string;
}
