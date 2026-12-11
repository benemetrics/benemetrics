import { events } from "../schema/events";
import { metrics } from "../schema/metrics";
import type { ClickHouseMigration } from "./types";

// Aggregate states keep exact distinct counts, including retried event IDs.
// Migration 0015 enabled projection rebuilding when ReplacingMergeTree merges.
export const migration: ClickHouseMigration = {
  name: "0016_release_list_projections",
  statements: () => [
    `SELECT throwIf(count() = 0, 'ClickHouse materialized CTE support is required') FROM system.settings WHERE name = 'enable_materialized_cte'`,
    `ALTER TABLE ${events.qualifiedName} ADD PROJECTION IF NOT EXISTS release_list (SELECT projectId, appId, release, uniqExact(id), min(receivedAt), max(receivedAt) GROUP BY projectId, appId, release)`,
    `ALTER TABLE ${events.qualifiedName} ADD PROJECTION IF NOT EXISTS release_hour (SELECT projectId, appId, release, toStartOfHour(receivedAt), uniqExact(id) GROUP BY projectId, appId, release, toStartOfHour(receivedAt))`,
    `ALTER TABLE ${metrics.qualifiedName} ADD PROJECTION IF NOT EXISTS release_list (SELECT projectId, appId, metric, dimension, min(receivedAt), max(receivedAt) GROUP BY projectId, appId, metric, dimension)`,
    `ALTER TABLE ${events.qualifiedName} MATERIALIZE PROJECTION release_list`,
    `ALTER TABLE ${events.qualifiedName} MATERIALIZE PROJECTION release_hour`,
    `ALTER TABLE ${metrics.qualifiedName} MATERIALIZE PROJECTION release_list`,
  ],
};
