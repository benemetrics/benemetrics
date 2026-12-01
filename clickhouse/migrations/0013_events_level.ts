import { clickhouseConfig } from "../config";
import { events } from "../schema/events";
import type { ClickHouseMigration } from "./types";

// `level` lets the Events tab filter by level in the store. MATERIALIZE
// COLUMN backfills the existing parts (as a background mutation). A store
// created by 0000 with the column already has it and skips this.
export const migration: ClickHouseMigration = {
  name: "0013_events_level",
  needed: async (db) =>
    (
      await db.rows(
        `SELECT name FROM system.columns
          WHERE database = {database:String}
            AND table = {table:String} AND name = 'level'`,
        { database: clickhouseConfig.database, table: events.name },
      )
    ).length === 0,
  statements: () => [
    `ALTER TABLE ${events.qualifiedName} ADD COLUMN level String MATERIALIZED ${events.columns.level.materialized}`,
    `ALTER TABLE ${events.qualifiedName} MATERIALIZE COLUMN level`,
  ],
};
