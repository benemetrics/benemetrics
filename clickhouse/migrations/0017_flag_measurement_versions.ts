import { clickhouseConfig, natsEngineConfig } from "../config";
import { flagExposures, flagExposuresMv, natsFlagExposures } from "../schema/flag-exposures";
import { flagMetrics, flagMetricsMv, natsFlagMetrics } from "../schema/flag-metrics";
import { quoteIdentifier } from "../schema/table";
import type { ClickHouseMigration } from "./types";

// A revision belongs in the ReplacingMergeTree key: otherwise background
// merges can discard a new measurement in favor of an older revision.
// Keep old rows under the empty revision, which is also the Postgres default.
export const migration: ClickHouseMigration = {
  name: "0017_flag_measurement_versions",
  statements: async (db) => {
    const statements: string[] = [];
    for (const [store, source, view, oldColumns] of [
      [flagExposures, natsFlagExposures, flagExposuresMv, "projectId, flagId, variantKey, userId"],
      [flagMetrics, natsFlagMetrics, flagMetricsMv, "projectId, flagId, variantKey, userId, metricName, value"],
    ] as const) {
      const tables = await db.rows<{ name: string; sorting_key: string }>(
        `SELECT name, sorting_key FROM system.tables WHERE database = {database:String} AND name IN {names:Array(String)}`,
        { database: clickhouseConfig.database, names: [store.name, `${store.name}_v2`] },
      );
      const previous = `${quoteIdentifier(store.database)}.${quoteIdentifier(`${store.name}_v2`)}`;
      const legacy = tables.some((table) => table.name === store.name && !table.sorting_key.includes("measurementVersion"));
      statements.push(view.dropSql, `DROP TABLE IF EXISTS ${source.qualifiedName}`);
      if (legacy) statements.push(`RENAME TABLE ${store.qualifiedName} TO ${previous}`);
      statements.push(store.createTableSql());
      if (legacy || tables.some((table) => table.name === `${store.name}_v2`))
        statements.push(`INSERT INTO ${store.qualifiedName} (${oldColumns}, measurementVersion) SELECT ${oldColumns}, '' FROM ${previous}`, `DROP TABLE ${previous}`);
      statements.push(source.createTableSql(natsEngineConfig), view.createSql);
    }
    return statements;
  },
};
