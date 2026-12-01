import { clickhouseConfig } from "../config";
import { eventsMv } from "../schema/events";
import { RECEIVED_AT_PARSE } from "../schema/table";
import type { ClickHouseMigration } from "./types";

// The materialized views are the only writers of the store tables. A view is
// dropped and recreated when its stored definition predates the current one —
// detected by the `RECEIVED_AT_PARSE` marker: views created before the
// null-parse guard (which skips junk messages instead of wedging the engine's
// insert loop) are stale.
export const migration: ClickHouseMigration = {
  name: "0003_events_mv",
  statements: async (db) => {
    const statements: string[] = [];
    const [existing] = await db.rows<{ create_table_query: string }>(
      `SELECT create_table_query FROM system.tables
        WHERE database = {database:String} AND name = {name:String}`,
      { database: clickhouseConfig.database, name: eventsMv.name },
    );
    if (existing && !existing.create_table_query.includes(RECEIVED_AT_PARSE)) {
      statements.push(eventsMv.dropSql);
    }
    statements.push(eventsMv.createSql);
    return statements;
  },
};
