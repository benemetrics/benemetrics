import { clickhouseConfig, natsEngineConfig } from "../config";
import { events, eventsMv, natsEvents } from "../schema/events";
import type { MigrationDb } from "./db";
import type { ClickHouseMigration } from "./types";

async function columnExists(
  db: MigrationDb,
  table: string,
  column: string,
): Promise<boolean> {
  const [row] = await db.rows<{ name: string }>(
    `SELECT name FROM system.columns
      WHERE database = {database:String}
        AND table = {table:String} AND name = {column:String}`,
    { database: clickhouseConfig.database, table, column },
  );
  return row !== undefined;
}

// `release` is the per-event projection used by the release read models. The
// engine table cannot be altered, so an older NATS table is recreated; the
// durable consumer position carries over.
export const migration: ClickHouseMigration = {
  name: "0009_events_release",
  statements: async (db) => {
    const statements: string[] = [];
    if (!(await columnExists(db, natsEvents.name, "release"))) {
      statements.push(`DROP TABLE IF EXISTS ${natsEvents.qualifiedName}`);
    }
    statements.push(natsEvents.createTableSql(natsEngineConfig));
    if (!(await columnExists(db, events.name, "release"))) {
      statements.push(
        `ALTER TABLE ${events.qualifiedName} ADD COLUMN release String`,
      );
    }
    statements.push(eventsMv.dropSql, eventsMv.createSql);
    return statements;
  },
};
