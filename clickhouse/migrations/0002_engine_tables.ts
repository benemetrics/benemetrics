import { clickhouseConfig, natsEngineConfig } from "../config";
import { natsEvents } from "../schema/events";
import { natsMetrics } from "../schema/metrics";
import type { MigrationDb } from "./db";
import type { ClickHouseMigration } from "./types";

const tableQuery = async (db: MigrationDb, table: string) => {
  const [row] = await db.rows<{ create_table_query: string }>(
    `SELECT create_table_query FROM system.tables
      WHERE database = {database:String} AND name = {table:String}`,
    { database: clickhouseConfig.database, table },
  );
  return row?.create_table_query ?? "";
};

const columnExists = async (
  db: MigrationDb,
  table: string,
  column: string,
): Promise<boolean> => {
  const [row] = await db.rows<{ name: string }>(
    `SELECT name FROM system.columns
      WHERE database = {database:String}
        AND table = {table:String} AND name = {column:String}`,
    { database: clickhouseConfig.database, table, column },
  );
  return row !== undefined;
};

// A NATS table cannot be altered: when an existing engine table predates the
// engine credentials or a column, it is recreated — the rows live in the
// stream, so the durable's position is what carries over.
export const migration: ClickHouseMigration = {
  name: "0002_engine_tables",
  statements: async (db) => {
    const statements: string[] = [];
    for (const table of [natsEvents, natsMetrics]) {
      // Engine tables created before the credentials carried none.
      if (!(await tableQuery(db, table.name)).includes("nats_username")) {
        statements.push(`DROP TABLE IF EXISTS ${table.qualifiedName}`);
      }
    }
    if (!(await columnExists(db, natsEvents.name, "issueEvents"))) {
      statements.push(`DROP TABLE IF EXISTS ${natsEvents.qualifiedName}`);
    }
    if (!(await columnExists(db, natsMetrics.name, "tags"))) {
      statements.push(`DROP TABLE IF EXISTS ${natsMetrics.qualifiedName}`);
    }
    statements.push(
      natsEvents.createTableSql(natsEngineConfig),
      natsMetrics.createTableSql(natsEngineConfig),
    );
    return statements;
  },
};
