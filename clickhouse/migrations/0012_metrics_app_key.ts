import { clickhouseConfig } from "../config";
import { ttlExpression } from "../schema/table";
import { metrics, metricsMv } from "../schema/metrics";
import type { ClickHouseMigration } from "./types";
import { readEventsInterval } from "./ttl";

// Metric reads filter by app, so `appId` joins the sort key. A sort key
// cannot be altered in place: the store and its view are recreated, and the
// samples are dropped (pre-release data, no backfill). A store created by
// 0000 with the new key already has it and skips this.
export const migration: ClickHouseMigration = {
  name: "0012_metrics_app_key",
  needed: async (db) => {
    const [table] = await db.rows<{ sorting_key: string }>(
      `SELECT sorting_key FROM system.tables
        WHERE database = {database:String} AND name = {name:String}`,
      { database: clickhouseConfig.database, name: metrics.name },
    );
    return !table?.sorting_key.includes("appId");
  },
  statements: async (db) => {
    const interval = await readEventsInterval(db);
    return [
      metricsMv.dropSql,
      `DROP TABLE IF EXISTS ${metrics.qualifiedName}`,
      metrics.createTableSql({
        ttlExpression: interval
          ? ttlExpression(interval.amount, interval.unit)
          : null,
      }),
      metricsMv.createSql,
    ];
  },
};
