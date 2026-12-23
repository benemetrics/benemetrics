import {
  afterEach, describe, expect, it,
  setSystemTime, spyOn,
} from "bun:test";
import { redis } from "bun";
import { startLlmRollup } from "../llm-rollup";
import { migration } from "clickhouse/migrations/0023_llm_hourly";
import type { MigrationDb } from "clickhouse/migrations/db";
import * as client from "clickhouse/client";
import { llmCallsDAO } from "clickhouse";
import { retentionDAO } from "clickhouse/dao/retention";
import { observability } from "../observability";
import { llmHourly, llmHourlySelect } from "clickhouse/schema/llm-calls";

const db = (rows: unknown[]): MigrationDb => ({
  command: async () => {},
  rows: async <T>() => rows as T[],
});

afterEach(() => spyOn(client, "chQuery").mockRestore());

describe("llm hourly rollup store", () => {
  it("is a migration: a table of the events' retention that a newer count replaces, and a backfill of the calls already stored", async () => {
    const statements = await migration.statements(
      db([
        {
          create_table_query:
            "CREATE TABLE x TTL toDateTime(receivedAt) + toIntervalWeek(2)",
        },
      ]),
    );
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain("benemetrics_llm_hourly");
    expect(statements[0]).toContain("ENGINE = ReplacingMergeTree(`version`)");
    expect(statements[0]).toContain(
      "TTL toDateTime(receivedAt) + toIntervalWeek(2)",
    );
    expect(statements[1]).toContain("INSERT INTO");
    expect(statements[1]).toContain("benemetrics_llm_calls` FINAL");
  });

  it("keeps latency as a sketch with a 1% error and no ceiling, so a call of a minute is not reported as 30 seconds", async () => {
    const [create] = await migration.statements(db([]));
    expect(create).toContain("AggregateFunction(quantilesDD(0.01, 0.5, 0.95), Float64)");
    expect(llmHourlySelect("")).toContain("quantilesDDState(0.01, 0.5, 0.95)(latencyMs)");
    const query = spyOn(client, "chQuery").mockResolvedValue([]);
    await llmCallsDAO.usage({
      projectId: "p",
      appId: "a",
      from: new Date(Date.now() - 7 * 86_400_000).toISOString(),
      groupBy: "model",
    });
    expect(query.mock.calls.at(-1)![0].sql).toContain(
      "quantilesDDMerge(0.01, 0.5, 0.95)(latencyState)",
    );
  });

  it("recomputes the hours of the calls received since a moment, from the calls with duplicates collapsed, replacing the hours' rows", async () => {
    const command = spyOn(client, "chCommand").mockResolvedValue();
    await llmCallsDAO.reconcileHourly("2026-12-21T10:00:00.000Z");
    const { sql, params } = command.mock.calls[0]![0];
    expect(sql).toContain("INSERT INTO `default`.`benemetrics_llm_hourly`");
    expect(sql).toContain("FROM `default`.`benemetrics_llm_calls` FINAL");
    expect(sql).toContain("receivedAt >= parseDateTime64BestEffort({since:String}, 3)");
    expect(sql).toContain("now64(3) AS version");
    expect(params).toEqual({ since: "2026-12-21T10:00:00.000Z" });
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

  it("returns every bucket of a 7 day hourly chart, not the first 20 rows", async () => {
    const query = spyOn(client, "chQuery").mockResolvedValue([]);
    for (const groupBy of ["hour", "day"] as const)
      await llmCallsDAO.usage({
        projectId: "p",
        appId: "a",
        from: new Date(Date.now() - 7 * 86_400_000).toISOString(),
        groupBy,
      });
    expect(query.mock.calls.map(([{ params }]) => params!.limit)).toEqual([200, 200]);
    await llmCallsDAO.usage({
      projectId: "p",
      appId: "a",
      from: new Date(Date.now() - 7 * 86_400_000).toISOString(),
      groupBy: "model",
    });
    expect(query.mock.calls.at(-1)![0].params!.limit).toBe(20);
    await llmCallsDAO.scoreUsage({
      projectId: "p",
      appId: "a",
      from: new Date(Date.now() - 30 * 86_400_000).toISOString(),
      groupBy: "day",
      limit: 100,
    });
    expect(query.mock.calls.at(-1)![0].params!.limit).toBe(200);
  });

  it("tells when each group was first and last called, and lists the releases by their latest call, the other groups by their calls", async () => {
    const row = {
      key: "2.0.0",
      calls: 3,
      tokensIn: 30,
      tokensOut: 6,
      tokensCached: 0,
      tokensReasoning: 0,
      cost: 0.3,
      pricedCalls: 3,
      errors: 0,
      p50: 1,
      p95: 2,
      firstSeen: "2026-12-20 10:00:00.000",
      lastSeen: "2026-12-22 08:30:00.000",
    };
    spyOn(client, "chQuery").mockResolvedValue([row]);
    const [usage] = await llmCallsDAO.usage({
      projectId: "p",
      appId: "a",
      from: new Date(Date.now() - 7 * 86_400_000).toISOString(),
      groupBy: "release",
    });
    expect(usage).toMatchObject({
      key: "2.0.0",
      firstSeen: "2026-12-20T10:00:00.000Z",
      lastSeen: "2026-12-22T08:30:00.000Z",
    });
    for (const window of [7, 1]) {
      expect(await sqlOf({ groupBy: "release", from: new Date(Date.now() - window * 86_400_000).toISOString() })).toContain(
        "ORDER BY lastSeen DESC, key ASC",
      );
      expect(await sqlOf({ from: new Date(Date.now() - window * 86_400_000).toISOString() })).toContain(
        "ORDER BY calls DESC, key ASC",
      );
    }
  });

  it("reads the rollup for a window of days", async () => {
    const sql = await sqlOf({});
    expect(sql).toContain("benemetrics_llm_hourly` FINAL");
    expect(await sqlOf({ groupBy: "day" })).toContain("toDate(hour, 'UTC')");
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

describe("LLM rollup sweep", () => {
  const start = () => {
    let sweep!: () => Promise<void>;
    spyOn(Bun, "cron").mockImplementation(((_: string, run: () => Promise<void>) => {
      sweep = run;
      return { unref() {} };
    }) as never);
    spyOn(client, "isClickHouseCircuitOpen").mockReturnValue(false);
    const reconcile = spyOn(llmCallsDAO, "reconcileHourly").mockResolvedValue();
    startLlmRollup();
    return { sweep, reconcile };
  };

  it("catches up a day at boot, then recomputes the last half hour each run, one replica at a time", async () => {
    const { sweep, reconcile } = start();
    await Bun.sleep(5);
    const day = Date.now() - Date.parse(reconcile.mock.calls[0]![0]);
    expect(Math.abs(day - 86_400_000)).toBeLessThan(5_000);
    spyOn(redis, "send").mockResolvedValue("OK");
    await sweep();
    const ten = Date.now() - Date.parse(reconcile.mock.calls[1]![0]);
    expect(Math.abs(ten - 1_800_000)).toBeLessThan(5_000);
    spyOn(redis, "send").mockResolvedValue(null as never);
    await sweep();
    expect(reconcile).toHaveBeenCalledTimes(2);
  });

  it("recomputes the last day on the hour, so calls that reached the store late are counted", async () => {
    const { sweep, reconcile } = start();
    await Bun.sleep(5);
    spyOn(redis, "send").mockResolvedValue("OK");
    setSystemTime(new Date("2026-12-21T10:00:20.000Z"));
    await sweep();
    setSystemTime();
    expect(Date.parse("2026-12-21T10:00:20.000Z") - Date.parse(reconcile.mock.calls[1]![0])).toBe(86_400_000);
  });

  it("reports a failed run and keeps going", async () => {
    const report = spyOn(observability, "report").mockReturnValue();
    spyOn(console, "error").mockReturnValue();
    const { sweep, reconcile } = start();
    await Bun.sleep(5);
    const failure = new Error("clickhouse down");
    reconcile.mockRejectedValue(failure);
    spyOn(redis, "send").mockResolvedValue("OK");
    await sweep();
    expect(report).toHaveBeenCalledWith(failure);
  });
});
