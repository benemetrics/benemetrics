import { createHmac } from "node:crypto";
import { clickhouseConfig, natsEngineConfig } from "../config";
import { natsEvents } from "../schema/events";
import { natsMetrics } from "../schema/metrics";
import { natsFlagExposures } from "../schema/flag-exposures";
import { natsFlagMetrics } from "../schema/flag-metrics";
import { natsLlmCalls } from "../schema/llm-calls";
import { natsLlmScores } from "../schema/llm-scores";
import { sqlString } from "../schema/table";
import type { MigrationDb } from "./db";

export async function reconcileNatsTables(db: MigrationDb, fingerprintKey: string | undefined): Promise<void> {
  if (!fingerprintKey) throw new Error("The NATS fingerprint key is missing: set CLICKHOUSE_NATS_FINGERPRINT_KEY or DATABASE_URL");
  const tables = [natsEvents, natsMetrics, natsFlagExposures, natsFlagMetrics, natsLlmCalls, natsLlmScores];
  const fingerprint = createHmac("sha256", fingerprintKey)
    .update(natsEngineConfig.password)
    .digest("hex");
  const existing = await db.rows<{ name: string; comment: string }>(
    `SELECT name, comment FROM system.tables WHERE database = {database:String} AND name IN {names:Array(String)}`,
    { database: clickhouseConfig.database, names: tables.map((table) => table.name) },
  );
  for (const table of tables) {
    const current = existing.find((row) => row.name === table.name);
    if (current?.comment === fingerprint) continue;
    if (current) await db.command(`DROP TABLE IF EXISTS ${table.qualifiedName} SYNC`);
    await db.command(table.createTableSql(natsEngineConfig));
    await db.command(`ALTER TABLE ${table.qualifiedName} MODIFY COMMENT ${sqlString(fingerprint)}`);
  }
}
