import { describe, expect, it } from "bun:test";
import { CLICKHOUSE_MIGRATIONS } from "clickhouse/migrations";
import { migration } from "clickhouse/migrations/0021_llm_calls";
import type { MigrationDb } from "clickhouse/migrations/db";
import {
  llmCalls,
  llmCallsMv,
  natsLlmCalls,
} from "clickhouse/schema/llm-calls";
import { TOPICS } from "../topics";

const db = (rows: unknown[]): MigrationDb => ({
  command: async () => {},
  rows: async <T>() => rows as T[],
});

describe("llm calls store", () => {
  it("is a migration, and creates the store, the NATS table and the view", async () => {
    expect(CLICKHOUSE_MIGRATIONS).toContain(migration);
    const statements = await migration.statements(
      db([
        {
          create_table_query:
            "CREATE TABLE x TTL toDateTime(receivedAt) + toIntervalWeek(2)",
        },
      ]),
    );
    expect(statements).toHaveLength(3);
    expect(statements[0]).toContain("benemetrics_llm_calls");
    expect(statements[0]).toContain(
      "TTL toDateTime(receivedAt) + toIntervalWeek(2)",
    );
    expect(statements[1]).toContain("ENGINE = NATS");
    expect(statements[1]).toContain(TOPICS.LLM_CALLS);
    expect(statements[2]).toBe(llmCallsMv.createSql);
  });

  it("is partitioned by the day of the call, so a read of FINAL merges one day at a time and the TTL drops whole days", async () => {
    const [create] = await migration.statements(
      db([{ create_table_query: "CREATE TABLE x TTL toDateTime(receivedAt) + toIntervalWeek(2)" }]),
    );
    expect(create).toContain("PARTITION BY toYYYYMMDD(`startedAt`)");
    expect(create).toContain("ttl_only_drop_parts = 1");
    expect(create).toContain("do_not_merge_across_partitions_select_final = 1");
  });

  it("finds a trace by its id without reading the app's history", async () => {
    const [create] = await migration.statements(db([]));
    expect(create).toContain("INDEX trace_id_bloom `traceId` TYPE bloom_filter(0.01) GRANULARITY 4");
  });

  it("drops a row whose times do not parse instead of wedging the engine", () => {
    expect(llmCallsMv.createSql).toContain(
      "parseDateTime64BestEffortOrNull(startedAt, 3)",
    );
    expect(llmCallsMv.createSql).toContain(
      "parsed_startedAt IS NOT NULL AND parsed_receivedAt IS NOT NULL",
    );
  });

  it("drops a call that started more than 30 days before it arrived or a day after, so one block never spans more partitions than ClickHouse accepts", () => {
    expect(llmCallsMv.createSql).toContain(
      "parsed_startedAt >= parsed_receivedAt - toIntervalDay(30)",
    );
    expect(llmCallsMv.createSql).toContain(
      "parsed_startedAt <= parsed_receivedAt + toIntervalDay(1)",
    );
  });

  it("reads the same columns the NATS table carries", () => {
    expect(natsLlmCalls.columnNames).toEqual(llmCalls.columnNames);
    expect(llmCalls.orderBy).toEqual([
      "projectId",
      "appId",
      "startedAt",
      "traceId",
      "spanId",
    ]);
  });
});
