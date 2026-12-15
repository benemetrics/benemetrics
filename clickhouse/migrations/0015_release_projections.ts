import { events } from "../schema/events";
import { metrics } from "../schema/metrics";
import type { ClickHouseMigration } from "./types";

// Each release's first event, and each metric dimension's first sample (a
// session's release), kept by ClickHouse inside the two tables, so the
// latest release (appReleases) reads a few rows per app instead of every
// event and session the project ever stored. A ReplacingMergeTree only takes
// a projection once merges are told to rebuild it; min() is the same whether
// duplicates are merged or not. Lightweight deletes stay refused (the
// default): one that empties a part drops its projection, and ClickHouse
// never merges parts whose projections differ. purgeApp uses ALTER DELETE.
export const migration: ClickHouseMigration = {
  name: "0015_release_projections",
  statements: () =>
    (
      [
        [events, "release"],
        [metrics, "metric, dimension"],
      ] as const
    ).flatMap(([table, keys]) => [
      `ALTER TABLE ${table.qualifiedName} MODIFY SETTING deduplicate_merge_projection_mode = 'rebuild'`,
      `ALTER TABLE ${table.qualifiedName} ADD PROJECTION IF NOT EXISTS releases (SELECT projectId, appId, ${keys}, min(receivedAt) GROUP BY projectId, appId, ${keys})`,
      `ALTER TABLE ${table.qualifiedName} MATERIALIZE PROJECTION releases`,
    ]),
};
