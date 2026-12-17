// Boot and migration runner.
//
// The schema is applied through the same retry/circuit path as every query, so
// a slow ClickHouse start retries instead of failing the process. A persistent
// failure is fatal: the server never runs half-wired.

import { chCommand, chCommandOnce, chQuery } from "../client";
import { clickhouseConfig } from "../config";
import { raw, type Params } from "../params";
import { clickhouseMigrations } from "../schema/migrations";
import { quoteIdentifier } from "../schema/table";
import { CLICKHOUSE_MIGRATIONS } from "./index";
import type { MigrationDb } from "./db";
import { reconcileNatsTables } from "./reconcile-nats";
import { reconcileQueryUser } from "./reconcile-query-user";
import { SQL } from "bun";

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function recordMigration(name: string): Promise<void> {
  await chCommand(
    raw(
      `INSERT INTO ${clickhouseMigrations.qualifiedName} (name) VALUES ({name:String})`,
      { name },
    ),
  );
}

/** Applies the pending migrations in order. */
async function runMigrations(): Promise<void> {
  await chCommand(raw(clickhouseMigrations.createTableSql()));

  const db: MigrationDb = {
    command: async (sql, params) => {
      await chCommand(raw(sql, params));
    },
    commandOnce: async (sql, params) => {
      await chCommandOnce(raw(sql, params));
    },
    rows: <T>(sql: string, params?: Params) =>
      chQuery<T>(raw(sql, params ?? {})),
  };

  const applied = new Set(
    (
      await chQuery<{ name: string }>(
        raw(`SELECT name FROM ${clickhouseMigrations.qualifiedName} FINAL`),
      )
    ).map((row) => row.name),
  );

  for (const migration of CLICKHOUSE_MIGRATIONS) {
    if (applied.has(migration.name)) continue;
    // Already in the target shape (an install predating the migrations):
    // record the history instead of rerunning the statements.
    if (migration.needed && !(await migration.needed(db))) {
      await recordMigration(migration.name);
      continue;
    }
    console.log(`[ClickHouse] Applying migration ${migration.name}`);
    for (const statement of await migration.statements(db)) {
      await chCommand(raw(statement));
    }
    await recordMigration(migration.name);
  }
  await reconcileNatsTables(db, process.env.CLICKHOUSE_NATS_FINGERPRINT_KEY ?? process.env.DATABASE_URL);
  await reconcileQueryUser(db);
}

async function retryInit(run: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await run();
      return;
    } catch (err) {
      if (attempt >= clickhouseConfig.init.attempts) throw err;
      console.error(
        `[init] ClickHouse attempt ${attempt}/${clickhouseConfig.init.attempts} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      await sleep(clickhouseConfig.init.delayMs);
    }
  }
}

// Boot order: NATS (stream + durable pull consumers) first — the engine
// tables attach to their consumers by name. Retries, then fails fast.
export async function initClickHouse(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const sql = new SQL(process.env.DATABASE_URL, { max: 1 });
  const connection = await sql.reserve();
  try {
    await connection`SELECT pg_advisory_lock(hashtext('benemetrics-clickhouse-migrations'), hashtext(${clickhouseConfig.database}))`;
    await retryInit(async () => {
      await chCommand(raw(`CREATE DATABASE IF NOT EXISTS ${quoteIdentifier(clickhouseConfig.database)}`));
      await runMigrations();
      console.log("[ClickHouse] Connected; events and metrics engine tables, views and stores ensured");
    });
  } finally {
    try {
      await connection`SELECT pg_advisory_unlock(hashtext('benemetrics-clickhouse-migrations'), hashtext(${clickhouseConfig.database}))`;
    } finally {
      connection.release();
      await sql.close();
    }
  }
}
