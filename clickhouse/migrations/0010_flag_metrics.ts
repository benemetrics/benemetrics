import { flagMetrics } from "../schema/flag-metrics";
import type { ClickHouseMigration } from "./types";

// Conversion events for flag experiments. A plain store table with a direct
// insert path: conversions are low-volume, and stats must see a tracked
// conversion immediately, so there is no NATS engine in between.
export const migration: ClickHouseMigration = {
  name: "0010_flag_metrics",
  statements: async () => [flagMetrics.createTableSql()],
};
