import { chMaterializedView, chNatsTable, chString, chTable } from "./table";

// Exposures reach ClickHouse through NATS like metrics: the backend batches
// them onto the subject, and the engine table + view move them into the
// store. Evaluation never waits on ClickHouse.
export const natsFlagExposures = chNatsTable(
  "nats_flag_exposures",
  {
    projectId: chString("projectId"),
    flagId: chString("flagId"),
    measurementVersion: chString("measurementVersion"),
    variantKey: chString("variantKey"),
    userId: chString("userId"),
  },
  {
    consumer: "clickhouse-flag-exposures",
    subject: "benemetrics.flags.exposures",
  },
);

// One row per user per arm once merged: the key has no time, so repeat
// evaluations collapse instead of piling up. Reads still count distinct
// users, which covers rows not merged yet.
export const flagExposures = chTable(
  "benemetrics_flag_exposures",
  {
    projectId: chString("projectId"),
    flagId: chString("flagId"),
    measurementVersion: chString("measurementVersion"),
    variantKey: chString("variantKey"),
    userId: chString("userId"),
  },
  {
    engine: "ReplacingMergeTree()",
    orderBy: ["projectId", "flagId", "measurementVersion", "variantKey", "userId"],
    settings:
      "index_granularity = 8192, fsync_after_insert = 1, fsync_part_directory = 1",
  },
);

export const flagExposuresMv = chMaterializedView(
  "benemetrics_flag_exposures_mv",
  flagExposures,
  `SELECT ${flagExposures.selectList} FROM ${natsFlagExposures.qualifiedName}`,
);

export type FlagExposureEvent = typeof flagExposures.$inferInsert;
