import { clickhouseConfig } from "../config";
import { events, natsEvents } from "../schema/events";
import { quoteIdentifier, ttlExpression } from "../schema/table";
import { readEventsInterval } from "./ttl";
import type { ClickHouseMigration } from "./types";

// The old table remains intact until the atomic exchange. The permanently
// detached NATS source keeps messages in its durable consumer across restarts.
// A leftover staging table identifies an interrupted exchange and is kept
// until the source is back. The view targets the table name across EXCHANGE.
// Startup migrations hold a Postgres lock.
export const migration: ClickHouseMigration = {
  name: "0018_events_app_key",
  statements: async (db) => {
    const stage = `${quoteIdentifier(clickhouseConfig.database)}.${quoteIdentifier(`${events.name}_app_key`)}`;
    const tables = await db.rows<{ name: string; sorting_key: string }>(
      `SELECT name, sorting_key FROM system.tables WHERE database = {database:String} AND name IN {names:Array(String)}`,
      { database: clickhouseConfig.database, names: [events.name, `${events.name}_app_key`, natsEvents.name] },
    );
    const current = tables.find((table) => table.name === events.name);
    if (!current) throw new Error("Event store is missing");
    const oldKey = !current.sorting_key.includes("appId");
    if (!oldKey && !tables.some((table) => table.name === `${events.name}_app_key`)) return [];

    if (tables.some((table) => table.name === natsEvents.name))
      await db.command(`DETACH TABLE ${natsEvents.qualifiedName} PERMANENTLY SYNC`);
    if (oldKey) {
      const interval = await readEventsInterval(db);
      await db.command(`DROP TABLE IF EXISTS ${stage} SYNC`);
      await db.command(events.createTableSql({
        ttlExpression: interval ? ttlExpression(interval.amount, interval.unit) : null,
      }).replace(events.qualifiedName, stage));
      await db.command(`ALTER TABLE ${stage} MODIFY SETTING deduplicate_merge_projection_mode = 'rebuild'`);
      await db.command(`ALTER TABLE ${stage} ADD PROJECTION releases (SELECT projectId, appId, release, min(receivedAt) GROUP BY projectId, appId, release)`);
      await db.command(`ALTER TABLE ${stage} ADD PROJECTION release_list (SELECT projectId, appId, release, uniqExact(id), min(receivedAt), max(receivedAt) GROUP BY projectId, appId, release)`);
      await db.command(`ALTER TABLE ${stage} ADD PROJECTION release_hour (SELECT projectId, appId, release, toStartOfHour(receivedAt), uniqExact(id) GROUP BY projectId, appId, release, toStartOfHour(receivedAt))`);
      await (db.commandOnce ?? db.command)(`INSERT INTO ${stage} (id, projectId, appId, envelopeHeader, envelopeItems, release, receivedAt) SELECT id, projectId, appId, envelopeHeader, envelopeItems, release, receivedAt FROM ${events.qualifiedName}`);
      await (db.commandOnce ?? db.command)(`EXCHANGE TABLES ${events.qualifiedName} AND ${stage}`);
    }
    await db.command(`ATTACH TABLE ${natsEvents.qualifiedName}`);
    await db.command(`DROP TABLE IF EXISTS ${stage} SYNC`);
    return [];
  },
};
