import { describe, expect, it } from "bun:test";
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
  it("creates the store with the events retention, partitioned by the day of the call and indexed by trace, then the NATS table and the view", async () => {
    const statements = await migration.statements(
      db([
        {
          create_table_query:
            "CREATE TABLE x TTL toDateTime(receivedAt) + toIntervalWeek(2)",
        },
      ]),
    );
    expect(statements).toHaveLength(3);
    const [create] = statements;
    expect(create).toContain("benemetrics_llm_calls");
    expect(create).toContain("TTL toDateTime(receivedAt) + toIntervalWeek(2)");
    expect(create).toContain("PARTITION BY toYYYYMMDD(`startedAt`)");
    expect(create).toContain("INDEX trace_id_bloom `traceId` TYPE bloom_filter(0.01) GRANULARITY 4");
    expect(create).toContain("INDEX received_minmax `receivedAt` TYPE minmax GRANULARITY 1");
    expect(create).toContain("ttl_only_drop_parts = 1");
    expect(create).toContain("do_not_merge_across_partitions_select_final = 1");
    expect(statements[1]).toContain(TOPICS.LLM_CALLS);
    expect(statements[2]).toBe(llmCallsMv.createSql);
    expect(natsLlmCalls.columnNames).toEqual(llmCalls.columnNames);
  });

  it("drops a call whose times do not parse, started over 30 days before it arrived or after a day, so a block never spans more partitions than ClickHouse accepts", () => {
    expect(llmCallsMv.createSql).toContain(
      "parsed_startedAt IS NOT NULL AND parsed_receivedAt IS NOT NULL",
    );
    expect(llmCallsMv.createSql).toContain(
      "parsed_startedAt >= parsed_receivedAt - toIntervalDay(30)",
    );
    expect(llmCallsMv.createSql).toContain(
      "parsed_startedAt <= parsed_receivedAt + toIntervalDay(1)",
    );
  });
});
