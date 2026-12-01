import { chDateTime64, chString, chTable } from "./table";

export const flagExposures = chTable(
  "benemetrics_flag_exposures",
  {
    projectId: chString("projectId"),
    flagId: chString("flagId"),
    variantKey: chString("variantKey"),
    userId: chString("userId"),
    recordedAt: chDateTime64("recordedAt"),
  },
  {
    engine: "ReplacingMergeTree()",
    orderBy: ["projectId", "flagId", "recordedAt", "variantKey", "userId"],
    settings:
      "index_granularity = 8192, fsync_after_insert = 1, fsync_part_directory = 1",
  },
);

export interface FlagExposureEvent {
  projectId: string;
  flagId: string;
  variantKey: string;
  userId: string;
  recordedAt: string;
}
