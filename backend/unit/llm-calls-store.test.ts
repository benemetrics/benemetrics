import { describe, expect, it } from "bun:test";
import { CLICKHOUSE_MIGRATIONS } from "clickhouse/migrations";
import { migration } from "clickhouse/migrations/0019_llm_calls";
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
  it("is the last migration, and creates the store, the NATS table and the view", async () => {
    expect(CLICKHOUSE_MIGRATIONS.at(-1)).toBe(migration);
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

  it("drops a row whose times do not parse instead of wedging the engine", () => {
    expect(llmCallsMv.createSql).toContain(
      "parseDateTime64BestEffortOrNull(startedAt, 3)",
    );
    expect(llmCallsMv.createSql).toContain(
      "parsed_startedAt IS NOT NULL AND parsed_receivedAt IS NOT NULL",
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
