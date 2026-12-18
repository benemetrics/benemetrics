import { describe, expect, it } from "bun:test";
import { CLICKHOUSE_MIGRATIONS } from "clickhouse/migrations";
import { migration } from "clickhouse/migrations/0020_llm_scores";
import type { MigrationDb } from "clickhouse/migrations/db";
import {
  llmScores,
  llmScoresMv,
  natsLlmScores,
} from "clickhouse/schema/llm-scores";
import { TOPICS } from "../topics";

const db = (rows: unknown[]): MigrationDb => ({
  command: async () => {},
  rows: async <T>() => rows as T[],
});

describe("llm scores store", () => {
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
    expect(statements[0]).toContain("benemetrics_llm_scores");
    expect(statements[0]).toContain(
      "TTL toDateTime(receivedAt) + toIntervalWeek(2)",
    );
    expect(statements[1]).toContain("ENGINE = NATS");
    expect(statements[1]).toContain(TOPICS.LLM_SCORES);
    expect(statements[2]).toBe(llmScoresMv.createSql);
  });

  it("keeps the latest score of one source for a name on a span", () => {
    expect(llmScores.engine).toBe("ReplacingMergeTree(receivedAt)");
    expect(llmScores.orderBy).toEqual([
      "projectId",
      "appId",
      "traceId",
      "spanId",
      "name",
      "source",
    ]);
  });

  it("drops a row whose time does not parse instead of wedging the engine", () => {
    expect(llmScoresMv.createSql).toContain(
      "parseDateTime64BestEffortOrNull(receivedAt, 3)",
    );
  });

  it("reads the same columns the NATS table carries", () => {
    expect(natsLlmScores.columnNames).toEqual(llmScores.columnNames);
  });
});
