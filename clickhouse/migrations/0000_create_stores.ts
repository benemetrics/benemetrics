import { events } from "../schema/events";
import { metrics } from "../schema/metrics";
import type { ClickHouseMigration } from "./types";

// The event store and the metric samples. ReplacingMergeTree + fsync:
// duplicates collapse on FINAL reads and an acknowledged insert survives a
// page-cache loss.
export const migration: ClickHouseMigration = {
  name: "0000_create_stores",
  statements: () => [events.createTableSql(), metrics.createTableSql()],
};
