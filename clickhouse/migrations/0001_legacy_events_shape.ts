import { clickhouseConfig } from "../config";
import { events, eventsMv } from "../schema/events";
import { metrics } from "../schema/metrics";
import {
  DEFAULT_EVENTS_TTL,
  quoteIdentifier,
  ttlExpression,
  type TtlUnit,
} from "../schema/table";
import type { MigrationDb } from "./db";
import { readEventsInterval } from "./ttl";
import type { ClickHouseMigration } from "./types";

// The rebuilt table keeps the retention the old table carried.
async function previousTtlInterval(
  db: MigrationDb,
): Promise<{ amount: number; unit: TtlUnit }> {
  return (await readEventsInterval(db)) ?? DEFAULT_EVENTS_TTL;
}

const OLD_TABLE = `${quoteIdentifier(
  clickhouseConfig.database,
)}.${quoteIdentifier("benemetrics_events_old")}`;

function legacyStatements(interval: {
  amount: number;
  unit: TtlUnit;
}): string[] {
  const expression =
    interval.amount > 0 ? ttlExpression(interval.amount, interval.unit) : null;
  return [
    eventsMv.dropSql,
    `RENAME TABLE ${events.qualifiedName} TO ${OLD_TABLE}`,
    events.createTableSql({ ttlExpression: null }),
    `INSERT INTO ${events.qualifiedName} (${events.columnNames
      .map(quoteIdentifier)
      .join(", ")})
     SELECT id,
            argMax(projectId, receivedAt),
            argMax(appId, receivedAt),
            argMax(envelopeHeader, receivedAt),
            argMax(envelopeItems, receivedAt),
            toDateTime64(max(receivedAt), 3)
       FROM ${OLD_TABLE}
      GROUP BY id`,
    `DROP TABLE ${OLD_TABLE}`,
    // The rebuilt table carries the same retention the old one had.
    ...(expression
      ? [
          `ALTER TABLE ${events.qualifiedName} MODIFY TTL ${expression}`,
          `ALTER TABLE ${metrics.qualifiedName} MODIFY TTL ${expression}`,
        ]
      : []),
  ];
}

// Data-preserving engine migration: the original `benemetrics_events` was a
// plain MergeTree keyed in seconds precision; the current shape is a
// ReplacingMergeTree keyed by (projectId, receivedAt, id) with millisecond
// timestamps so redelivered messages collapse and events inside the same
// second keep a stable order.
export const migration: ClickHouseMigration = {
  name: "0001_legacy_events_shape",
  needed: async (db: MigrationDb) => {
    const [table] = await db.rows<{ engine: string }>(
      `SELECT engine FROM system.tables
        WHERE database = {database:String} AND name = {name:String}`,
      { database: clickhouseConfig.database, name: events.name },
    );
    if (!table) return false;
    const [receivedAt] = await db.rows<{ type: string }>(
      `SELECT type FROM system.columns
        WHERE database = {database:String}
          AND table = {table:String} AND name = {column:String}`,
      {
        database: clickhouseConfig.database,
        table: events.name,
        column: "receivedAt",
      },
    );
    return !(
      table.engine === "ReplacingMergeTree" &&
      receivedAt?.type === "DateTime64(3)"
    );
  },
  statements: async (db) => legacyStatements(await previousTtlInterval(db)),
};
