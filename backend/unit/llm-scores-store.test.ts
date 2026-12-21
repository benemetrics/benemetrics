import { describe, expect, it } from "bun:test";
import { migration } from "clickhouse/migrations/0022_llm_scores";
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
  it("creates the store, the NATS table and the view, keeping the latest score of a source for a name on a span", async () => {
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
    expect(statements[0]).toContain("TTL toDateTime(receivedAt) + toIntervalWeek(2)");
    expect(statements[1]).toContain(TOPICS.LLM_SCORES);
    expect(statements[2]).toBe(llmScoresMv.createSql);
    expect(llmScores.engine).toBe("ReplacingMergeTree(receivedAt)");
    expect(llmScores.orderBy).toEqual([
      "projectId",
      "appId",
      "traceId",
      "spanId",
      "name",
      "source",
    ]);
    expect(natsLlmScores.columnNames).toEqual(llmScores.columnNames);
  });

  it("drops a row whose time does not parse instead of wedging the engine", () => {
    expect(llmScoresMv.createSql).toContain(
      "parseDateTime64BestEffortOrNull(receivedAt, 3)",
    );
  });
});
