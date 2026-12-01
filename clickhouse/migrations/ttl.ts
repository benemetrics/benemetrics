import { clickhouseConfig } from "../config";
import { events } from "../schema/events";
import type { TtlUnit } from "../schema/table";
import type { MigrationDb } from "./db";

interface EventsInterval {
  amount: number;
  unit: TtlUnit;
}

// The lifetime read back from a table definition: null when the table carries
// no retention (or does not exist). ClickHouse writes the TTL expression into
// the stored CREATE TABLE query.
export async function readEventsInterval(
  db: MigrationDb,
): Promise<EventsInterval | null> {
  const [table] = await db.rows<{ create_table_query: string }>(
    `SELECT create_table_query
       FROM system.tables
      WHERE database = {database:String} AND name = {name:String}`,
    { database: clickhouseConfig.database, name: events.name },
  );
  const match = /\btoInterval(Month|Week|Day|Year)\((\d+)\)/i.exec(
    table?.create_table_query ?? "",
  );
  if (!match) return null;
  return {
    amount: Number(match[2]),
    unit: match[1]!.toLowerCase() as TtlUnit,
  };
}
