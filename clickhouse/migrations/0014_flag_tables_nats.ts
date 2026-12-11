import { clickhouseConfig, natsEngineConfig } from "../config";
import {
  flagExposures,
  flagExposuresMv,
  natsFlagExposures,
} from "../schema/flag-exposures";
import {
  flagMetrics,
  flagMetricsMv,
  natsFlagMetrics,
} from "../schema/flag-metrics";
import { quoteIdentifier } from "../schema/table";
import type { ClickHouseMigration } from "./types";

// Flag exposures and conversions move off the request path: the backend
// batches them onto NATS and an engine table + view load the stores, like
// metrics. `recordedAt` leaves the stores (nothing read it), and with it the
// sort key, so repeat rows for a user collapse on merge. A sort key cannot be
// altered in place: an old store is renamed, recreated, refilled with its
// rows minus `recordedAt` (the stats count distinct users, so they do not
// change), and dropped. A store created with the new shape skips that. A
// `<store>_v1` left by an attempt that failed after the rename is copied and
// dropped on the next one; copying twice is harmless, as duplicates collapse.
export const migration: ClickHouseMigration = {
  name: "0014_flag_tables_nats",
  statements: async (db) => {
    const statements: string[] = [];
    for (const [store, nats, view] of [
      [flagExposures, natsFlagExposures, flagExposuresMv],
      [flagMetrics, natsFlagMetrics, flagMetricsMv],
    ] as const) {
      const tables = await db.rows<{ name: string; sorting_key: string }>(
        `SELECT name, sorting_key FROM system.tables
          WHERE database = {database:String} AND name IN {names:Array(String)}`,
        {
          database: clickhouseConfig.database,
          names: [store.name, `${store.name}_v1`],
        },
      );
      const old = `${quoteIdentifier(store.database)}.${quoteIdentifier(`${store.name}_v1`)}`;
      const oldShape = tables.some(
        (table) =>
          table.name === store.name && table.sorting_key.includes("recordedAt"),
      );
      if (oldShape)
        statements.push(`RENAME TABLE ${store.qualifiedName} TO ${old}`);
      statements.push(store.createTableSql());
      if (oldShape || tables.some((table) => table.name !== store.name))
        statements.push(
          `INSERT INTO ${store.qualifiedName} (${store.selectList})
           SELECT ${store.selectList.replace("`measurementVersion`", "'' AS `measurementVersion`")} FROM ${old}`,
          `DROP TABLE ${old}`,
        );
      statements.push(nats.createTableSql(natsEngineConfig), view.createSql);
    }
    return statements;
  },
};
