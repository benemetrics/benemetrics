import { clickhouseConfig } from "../config";
import { metrics, metricsMv } from "../schema/metrics";
import type { ClickHouseMigration } from "./types";

// The metrics' store table and its materialized view gain the tags column on
// an existing installation; the view is recreated when it predates it.
export const migration: ClickHouseMigration = {
  name: "0005_metrics_tags",
  statements: async (db) => {
    const statements: string[] = [];
    const [column] = await db.rows<{ name: string }>(
      `SELECT name FROM system.columns
        WHERE database = {database:String}
          AND table = {table:String} AND name = {column:String}`,
      {
        database: clickhouseConfig.database,
        table: metrics.name,
        column: "tags",
      },
    );
    if (!column) {
      statements.push(
        `ALTER TABLE ${metrics.qualifiedName} ADD COLUMN tags String`,
      );
    }
    const [view] = await db.rows<{ create_table_query: string }>(
      `SELECT create_table_query FROM system.tables
        WHERE database = {database:String} AND name = {name:String}`,
      { database: clickhouseConfig.database, name: metricsMv.name },
    );
    if (view && !view.create_table_query.includes("tags")) {
      statements.push(metricsMv.dropSql);
    }
    statements.push(metricsMv.createSql);
    return statements;
  },
};
