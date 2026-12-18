import { expect, test } from "bun:test";
import { reconcileNatsTables } from "clickhouse/migrations/reconcile-nats";
import { createHmac } from "node:crypto";
import { natsEngineConfig } from "clickhouse/config";

const databaseUrl = "postgres://user:secret@db/app";

test("rebuilds changed NATS sources and leaves their views in place", async () => {
  const statements: string[] = [];
  await reconcileNatsTables({
    rows: async <T>() => [{ name: "nats_events", comment: "old" }] as T[],
    command: async (sql: string) => { statements.push(sql); },
  }, databaseUrl);
  expect(statements.some((sql) => sql.includes("DROP TABLE IF EXISTS") && sql.includes("nats_events"))).toBe(true);
  expect(statements.some((sql) => sql.includes("DROP TABLE") && sql.includes("_mv"))).toBe(false);
  expect(statements.some((sql) => sql.includes("MODIFY COMMENT"))).toBe(true);
});

test("recreates a source if a previous attempt left it missing", async () => {
  const statements: string[] = [];
  await reconcileNatsTables({
    rows: async <T>() => [] as T[],
    command: async (sql: string) => { statements.push(sql); },
  }, databaseUrl);
  expect(statements.some((sql) => sql.includes("CREATE TABLE IF NOT EXISTS") && sql.includes("nats_events"))).toBe(true);
  expect(statements.some((sql) => sql.includes("CREATE TABLE IF NOT EXISTS") && sql.includes("nats_llm_calls"))).toBe(true);
  expect(statements.some((sql) => sql.includes("CREATE TABLE IF NOT EXISTS") && sql.includes("nats_llm_scores"))).toBe(true);
});

test("keeps matching sources attached", async () => {
  const statements: string[] = [];
  const comment = createHmac("sha256", databaseUrl).update(natsEngineConfig.password).digest("hex");
  await reconcileNatsTables({
    rows: async <T>() => ["nats_events", "nats_metrics", "nats_flag_exposures", "nats_flag_metrics", "nats_llm_calls", "nats_llm_scores"].map((name) => ({ name, comment })) as T[],
    command: async (sql: string) => { statements.push(sql); },
  }, databaseUrl);
  expect(statements).toEqual([]);
});

test("refuses to fingerprint the credentials without a key", async () => {
  const statements: string[] = [];
  await expect(
    reconcileNatsTables({
      rows: async <T>() => [] as T[],
      command: async (sql: string) => { statements.push(sql); },
    }, ""),
  ).rejects.toThrow("fingerprint key");
  expect(statements).toEqual([]);
});
