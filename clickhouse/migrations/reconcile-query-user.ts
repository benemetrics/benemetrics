import { queryConfig } from "../config";
import { describeError } from "../errors";
import { events, issueEvents } from "../schema/events";
import { metrics } from "../schema/metrics";
import { sqlString } from "../schema/table";
import type { MigrationDb } from "./db";

export async function reconcileQueryUser(db: MigrationDb): Promise<void> {
  const user = queryConfig.user;
  const identified = `IDENTIFIED WITH sha256_password BY ${sqlString(queryConfig.password)} SETTINGS PROFILE '${user}'`;
  try {
    await db.command(
      `CREATE SETTINGS PROFILE OR REPLACE ${user} SETTINGS max_execution_time = 10, max_rows_to_read = 100000000, max_bytes_to_read = 10000000000, max_memory_usage = 1000000000, max_threads = 4, max_result_rows = 201, max_result_bytes = 10000000, result_overflow_mode = 'throw'`,
    );
    await db.command(`CREATE USER IF NOT EXISTS ${user} ${identified}`);
    await db.command(`ALTER USER ${user} ${identified}`);
    await db.command(`REVOKE ALL ON *.* FROM ${user}`);
    for (const store of [events, metrics, issueEvents]) {
      await db.command(
        `CREATE ROW POLICY OR REPLACE ${user}_${store.name} ON ${store.qualifiedName} USING projectId = getSetting('SQL_project') AND appId = getSetting('SQL_app') AND getSetting('readonly') = 1 TO ${user}`,
      );
      await db.command(`GRANT SELECT ON ${store.qualifiedName} TO ${user}`);
    }
  } catch (error) {
    console.error(
      "[ClickHouse] The query user could not be set up, so SQL queries are unavailable:",
      describeError(error),
    );
  }
}
