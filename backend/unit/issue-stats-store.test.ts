import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { CLICKHOUSE_MIGRATIONS } from "clickhouse/migrations";
import { migration } from "clickhouse/migrations/0024_issue_stats";
import type { MigrationDb } from "clickhouse/migrations/db";
import * as client from "clickhouse/client";
import { issueEventsDAO } from "clickhouse";
import { retentionDAO } from "clickhouse/dao/retention";
import { issueStats, issueStatsMv } from "clickhouse/schema/events";

const db = (rows: unknown[]): MigrationDb => ({
  command: async () => {},
  rows: async <T>() => rows as T[],
});

afterEach(() => {
  spyOn(client, "chQuery").mockRestore();
  spyOn(client, "chCommand").mockRestore();
});

describe("issue stats store", () => {
  it("is the last migration: a table with the events retention, a view from the issue events, and a backfill of the events already stored", async () => {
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
    expect(statements[0]).toContain("benemetrics_issue_stats");
    expect(statements[0]).toContain("ENGINE = AggregatingMergeTree");
    expect(statements[0]).toContain("ORDER BY (`appId`, `fingerprint`, `projectId`)");
    expect(statements[0]).toContain(
      "TTL toDateTime(receivedAt) + toIntervalWeek(2)",
    );
    expect(statements[1]).toBe(issueStatsMv.createSql);
    expect(statements[1]).toContain("FROM `default`.`benemetrics_issue_events`");
    expect(statements[2]).toContain("INSERT INTO");
    expect(statements[2]).toContain("benemetrics_issue_stats");
    expect(statements[2]).toContain("benemetrics_issue_events` FINAL");
  });

  it("counts the distinct event ids, so an event stored twice (a client's retry, a redelivery) counts once", async () => {
    expect(issueStatsMv.createSql).toContain("uniqCombined64State(eventId) AS events");
    expect(issueStatsMv.createSql).not.toContain("count()");
    const query = spyOn(client, "chQuery").mockResolvedValue([]);
    await issueEventsDAO.list({ appId: "a", filter: {} });
    expect(query.mock.calls.at(-1)![0].sql).toContain(
      "uniqCombined64Merge(events) AS event_count",
    );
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
      commands.filter((sql) => sql.includes(issueStats.qualifiedName)),
    ).toHaveLength(3);
  });
});

describe("issue list reads", () => {
  const sqlOf = async (filter: Record<string, unknown>) => {
    const query = spyOn(client, "chQuery").mockResolvedValue([]);
    await issueEventsDAO.list({ appId: "a", filter });
    return query.mock.calls.at(-1)![0].sql;
  };

  it("reads the stats unless the filter looks into the events themselves", async () => {
    for (const filter of [
      {},
      { types: ["error"] },
      { excludedTypes: ["message"] },
      { text: ["boom"] },
      { after: "2026-01-01T00:00:00.000Z", timesSeenMin: 2 },
    ]) {
      const sql = await sqlOf(filter);
      expect(sql).toContain("benemetrics_issue_stats");
      expect(sql).not.toContain("benemetrics_issue_events");
    }
  });

  it("reads the events when the filter names a level, environment, user, release or tag", async () => {
    for (const filter of [
      { levels: ["error"] },
      { excludedLevels: ["info"] },
      { environments: ["prod"] },
      { users: ["u1"] },
      { releases: ["1.0"] },
      { tags: ["os:linux"] },
      { excludedTags: ["os:linux"] },
    ])
      expect(await sqlOf(filter)).toContain("benemetrics_issue_events");
  });
});
