import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { CLICKHOUSE_MIGRATIONS } from "clickhouse/migrations";
import { migration } from "clickhouse/migrations/0023_llm_hourly";
import type { MigrationDb } from "clickhouse/migrations/db";
import * as client from "clickhouse/client";
import { llmCallsDAO } from "clickhouse";
import { retentionDAO } from "clickhouse/dao/retention";
import { llmHourly, llmHourlyMv } from "clickhouse/schema/llm-calls";

const db = (rows: unknown[]): MigrationDb => ({
  command: async () => {},
  rows: async <T>() => rows as T[],
});

afterEach(() => spyOn(client, "chQuery").mockRestore());

describe("llm hourly rollup store", () => {
  it("is the last migration: a table with the events retention, a view from the calls, and a backfill of the calls already stored", async () => {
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
    expect(statements[0]).toContain("benemetrics_llm_hourly");
    expect(statements[0]).toContain("ENGINE = AggregatingMergeTree");
    expect(statements[0]).toContain(
      "TTL toDateTime(receivedAt) + toIntervalWeek(2)",
    );
    expect(statements[1]).toBe(llmHourlyMv.createSql);
    expect(statements[1]).toContain("FROM `default`.`benemetrics_llm_calls`");
    expect(statements[1]).toContain("kind = 'generation'");
    expect(statements[2]).toContain("INSERT INTO");
    expect(statements[2]).toContain("benemetrics_llm_hourly");
    expect(statements[2]).toContain("benemetrics_llm_calls` FINAL");
  });

  it("is kept to the events retention, and purged with its app and project", async () => {
    const commands: string[] = [];
    spyOn(client, "chCommand").mockImplementation(async ({ sql }) => {
      commands.push(sql);
    });
    spyOn(client, "chQuery").mockResolvedValue([]);
    await retentionDAO.set(2, "week");
    await retentionDAO.purgeApp("p", "a");
    await retentionDAO.purgeProject("p");
    expect(
      commands.filter((sql) => sql.includes(llmHourly.qualifiedName)),
    ).toHaveLength(3);
    spyOn(client, "chCommand").mockRestore();
  });
});

describe("LLM usage reads", () => {
  const sqlOf = async (options: Record<string, unknown>) => {
    const query = spyOn(client, "chQuery").mockResolvedValue([]);
    await llmCallsDAO.usage({
      projectId: "p",
      appId: "a",
      from: new Date(Date.now() - 7 * 86_400_000).toISOString(),
      groupBy: "model",
      ...options,
    });
    return query.mock.calls.at(-1)![0].sql;
  };

  it("reads the rollup for a window of days", async () => {
    const sql = await sqlOf({});
    expect(sql).toContain("benemetrics_llm_hourly");
    expect(sql).not.toContain("FINAL");
    expect(await sqlOf({ groupBy: "day" })).toContain("toDate(hour)");
  });

  it("reads the calls for a short window, a user, or per user, which the rollup does not hold", async () => {
    const day = new Date(Date.now() - 86_400_000).toISOString();
    for (const options of [
      { from: day },
      { userId: "u1" },
      { groupBy: "user" },
    ])
      expect(await sqlOf(options)).toContain("benemetrics_llm_calls");
  });
});
