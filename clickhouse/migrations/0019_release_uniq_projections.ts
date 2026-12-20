import { events } from "../schema/events";
import type { ClickHouseMigration } from "./types";

// uniqExact states hold every event ID, so merging them for one app cost
// hundreds of milliseconds at millions of events. uniq states are small and
// still count a retried event ID once; the count is exact up to 65,536
// distinct IDs per group and within about 1% above that.
export const migration: ClickHouseMigration = {
  name: "0019_release_uniq_projections",
  statements: () => [
    `ALTER TABLE ${events.qualifiedName} DROP PROJECTION IF EXISTS release_list`,
    `ALTER TABLE ${events.qualifiedName} DROP PROJECTION IF EXISTS release_hour`,
    `ALTER TABLE ${events.qualifiedName} ADD PROJECTION release_list (SELECT projectId, appId, release, uniq(id), min(receivedAt), max(receivedAt) GROUP BY projectId, appId, release)`,
    `ALTER TABLE ${events.qualifiedName} ADD PROJECTION release_hour (SELECT projectId, appId, release, toStartOfHour(receivedAt), uniq(id) GROUP BY projectId, appId, release, toStartOfHour(receivedAt))`,
    `ALTER TABLE ${events.qualifiedName} MATERIALIZE PROJECTION release_list`,
    `ALTER TABLE ${events.qualifiedName} MATERIALIZE PROJECTION release_hour`,
  ],
};
