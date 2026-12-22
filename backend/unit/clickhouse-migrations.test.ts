/**
 * Unit coverage for the ClickHouse schema/migration helpers. They are pure
 * metadata + probe logic; a fake MigrationDb is enough to exercise both
 * branches without a live ClickHouse.
 */
import { describe, it, expect, mock } from "bun:test";
import { readdirSync } from "node:fs";
import { CLICKHOUSE_MIGRATIONS } from "clickhouse/migrations";
import {
  RECEIVED_AT_PARSE,
  chDateTime64,
  chFloat64,
  chMaterializedView,
  chNatsTable,
  chString,
  chTable,
  quoteIdentifier,
  sqlString,
  ttlExpression,
} from "clickhouse/schema/table";
import {
  ClickHouseUnavailableError,
  describeError,
  isTransientChError,
} from "clickhouse/errors";
import { readEventsInterval } from "clickhouse/migrations/ttl";
import { migration as legacyMigration } from "clickhouse/migrations/0001_legacy_events_shape";
import { migration as engineMigration } from "clickhouse/migrations/0002_engine_tables";
import { migration as eventsMvMigration } from "clickhouse/migrations/0003_events_mv";
import { migration as metricsTagsMigration } from "clickhouse/migrations/0005_metrics_tags";
import { migration as eventsTtlMigration } from "clickhouse/migrations/0006_events_ttl";
import { migration as dropIssueEventsMigration } from "clickhouse/migrations/0007_drop_issue_events";
import { migration as issueEventsMigration } from "clickhouse/migrations/0008_issue_events";
import { migration as eventsReleaseMigration } from "clickhouse/migrations/0009_events_release";
import { migration as flagTablesMigration } from "clickhouse/migrations/0014_flag_tables_nats";
import { flagExposures } from "clickhouse/schema/flag-exposures";
import { flagMetrics } from "clickhouse/schema/flag-metrics";
import type { MigrationDb } from "clickhouse/migrations/db";

function fakeDb(...responses: unknown[][]): MigrationDb {
  let index = 0;
  return {
    command: async () => {},
    rows: async <T>() => (responses[index++] ?? []) as T[],
  };
}

describe("ClickHouse table metadata", () => {
  it("quotes identifiers and strings, builds a MergeTree CREATE statement with TTL, partition and settings, and a NATS table and a materialized view", () => {
    {
      expect(quoteIdentifier("a`b")).toBe("`a``b`");
      expect(sqlString("a\\b'c")).toBe("'a\\\\b\\'c'");
      expect(ttlExpression(2, "week")).toBe(
        "toDateTime(receivedAt) + toIntervalWeek(2)",
      );
    }
    {
      mock.clearAllMocks();
      const table = chTable(
        "events",
        {
          id: chString("id"),
          receivedAt: chDateTime64("receivedAt"),
          ratio: chFloat64("ratio"),
          note: chString("note", { insert: false, default: "'x'" }),
          upper: chString("upper", { materialized: "upper(note)" }),
        },
        {
          engine: "MergeTree",
          orderBy: ["id"],
          partitionBy: "cityHash64(`id`) % 4",
          indexes: ["INDEX id_bloom `id` TYPE bloom_filter GRANULARITY 1"],
          ttl: true,
          settings: "index_granularity = 8192",
        },
      );

      expect(table.qualifiedName).toBe("`default`.`events`");
      expect(table.selectList).toContain("`receivedAt`");
      expect(table.payloadSelectList).not.toContain("`receivedAt`");
      expect(table.insertColumnList).not.toContain("`note`");
      // A materialized column is computed by the store: never written.
      expect(table.payloadSelectList).not.toContain("`upper`");
      expect(table.insertColumnList).not.toContain("`upper`");
      expect(table.selectList).toContain("`upper`");

      const sql = table.createTableSql({ ttlExpression: "TTL_EXPR" });
      expect(sql).toContain("ENGINE = MergeTree");
      expect(sql).toContain("PARTITION BY cityHash64(`id`) % 4");
      expect(sql).toContain("INDEX id_bloom `id` TYPE bloom_filter GRANULARITY 1");
      expect(sql).toContain("TTL TTL_EXPR");
      expect(sql).toContain("SETTINGS index_granularity = 8192");
      expect(sql).toContain("`note` String DEFAULT 'x'");
      expect(sql).toContain("`upper` String MATERIALIZED upper(note)");

      expect(table.createTableSql()).not.toContain("TTL ");
    }
    {
      mock.clearAllMocks();
      const nats = chNatsTable(
        "nats_events",
        { id: chString("id") },
        { consumer: "consumer", subject: "events.>" },
      );
      const natsSql = nats.createTableSql({
        url: "nats://x",
        user: "u",
        password: "p",
        stream: "s",
      });
      expect(natsSql).toContain("ENGINE = NATS");
      expect(natsSql).toContain("nats_username = 'u'");
      expect(natsSql).toContain("nats_subjects = 'events.>'");

      const view = chMaterializedView(
        "mv",
        { qualifiedName: "`default`.`events`" },
        " SELECT 1 ",
      );
      expect(view.dropSql).toBe("DROP TABLE IF EXISTS `default`.`mv`");
      expect(view.createSql).toContain("TO `default`.`events` AS");
      expect(view.createSql.endsWith("SELECT 1")).toBe(true);
    }
  });
});

describe("ClickHouse error classification", () => {
  it("classifies transient codes, causes and messages", () => {
    expect(isTransientChError({ code: "ECONNRESET" })).toBe(true);
    expect(
      isTransientChError(new Error("outer", { cause: { code: "EPIPE" } })),
    ).toBe(true);
    expect(isTransientChError(new Error("socket hang up"))).toBe(true);
    expect(isTransientChError(new Error("syntax error"))).toBe(false);
    expect(isTransientChError(null)).toBe(false);
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError("boom")).toBe("boom");
    expect(new ClickHouseUnavailableError("down").name).toBe(
      "ClickHouseUnavailableError",
    );
  });
});

describe("ClickHouse migrations", () => {
  it("registers every migration file once", () => {
    expect(CLICKHOUSE_MIGRATIONS.map(({ name }) => name).sort()).toEqual(
      readdirSync(`${import.meta.dir}/../../clickhouse/migrations`)
        .filter((file) => /^\d{4}_/.test(file))
        .map((file) => file.replace(/\.ts$/, ""))
        .sort(),
    );
  });

  it("reads the events retention interval", async () => {
    expect(
      await readEventsInterval(
        fakeDb([{ create_table_query: "... TTL toIntervalWeek(2) ..." }]),
      ),
    ).toEqual({ amount: 2, unit: "week" });
    expect(await readEventsInterval(fakeDb([]))).toBeNull();
  });

  it("legacy migration probes the engine and timestamp precision", async () => {
    expect(await legacyMigration.needed!(fakeDb([]))).toBe(false);
    expect(
      await legacyMigration.needed!(
        fakeDb([{ engine: "ReplacingMergeTree" }], [{ type: "DateTime64(3)" }]),
      ),
    ).toBe(false);
    expect(
      await legacyMigration.needed!(
        fakeDb([{ engine: "MergeTree" }], [{ type: "DateTime64(3)" }]),
      ),
    ).toBe(true);
    expect(
      await legacyMigration.needed!(
        fakeDb([{ engine: "ReplacingMergeTree" }], [{ type: "DateTime" }]),
      ),
    ).toBe(true);

    const withTtl = await legacyMigration.statements(
      fakeDb([{ create_table_query: "... toIntervalDay(5) ..." }]),
    );
    expect(withTtl.some((sql) => sql.startsWith("ALTER TABLE"))).toBe(true);
    // amount 0 means "no retention": no ALTER TTL statements.
    const withoutTtl = await legacyMigration.statements(
      fakeDb([{ create_table_query: "... toIntervalDay(0) ..." }]),
    );
    expect(withoutTtl.some((sql) => sql.startsWith("ALTER TABLE"))).toBe(false);
  });

  it("engine migration drops stale NATS tables", async () => {
    const statements = await engineMigration.statements(
      fakeDb(
        [{ create_table_query: "nats_username" }],
        [{ create_table_query: "nats_username" }],
        [{ name: "issueEvents" }],
        [{ name: "tags" }],
      ),
    );
    expect(statements.filter((sql) => sql.startsWith("DROP"))).toEqual([]);

    const missing = await engineMigration.statements(fakeDb([], [], [], []));
    expect(missing.filter((sql) => sql.startsWith("DROP"))).toHaveLength(4);
  });

  it("recreates the events materialized view when its marker is stale, drops the retired issue index, adds metrics tags, seeds the events TTL only when none exists, and creates the issue index with the events retention", async () => {
    {
      const current = await eventsMvMigration.statements(
        fakeDb([{ create_table_query: RECEIVED_AT_PARSE }]),
      );
      expect(current).toHaveLength(1);
      const stale = await eventsMvMigration.statements(
        fakeDb([{ create_table_query: "old view" }]),
      );
      expect(stale).toHaveLength(2);
      const absent = await eventsMvMigration.statements(fakeDb([]));
      expect(absent).toHaveLength(1);
    }
    {
      mock.clearAllMocks();
      const statements = await dropIssueEventsMigration.statements(fakeDb([]));
      expect(statements).toHaveLength(2);
      expect(
        statements.every(
          (sql) =>
            sql.startsWith("DROP TABLE IF EXISTS") &&
            sql.includes("benemetrics_issue_events"),
        ),
      ).toBe(true);
    }
    {
      mock.clearAllMocks();
      const have = await metricsTagsMigration.statements(
        fakeDb([{ name: "tags" }], [{ create_table_query: "tags" }]),
      );
      expect(have).toHaveLength(1);
      const missing = await metricsTagsMigration.statements(
        fakeDb([], [{ create_table_query: "old" }]),
      );
      expect(missing.some((sql) => sql.includes("ADD COLUMN tags"))).toBe(true);
      expect(missing.some((sql) => sql.startsWith("DROP"))).toBe(true);
    }
    {
      mock.clearAllMocks();
      expect(
        await eventsTtlMigration.statements(
          fakeDb([{ create_table_query: "... toIntervalDay(1) ..." }]),
        ),
      ).toEqual([]);
      const seeded = await eventsTtlMigration.statements(fakeDb([]));
      expect(seeded).toHaveLength(2);
      expect(seeded.every((sql) => sql.includes("MODIFY TTL"))).toBe(true);
    }
    {
      mock.clearAllMocks();
      const [withTtl] = await issueEventsMigration.statements(
        fakeDb([{ create_table_query: "... TTL toIntervalWeek(2) ..." }]),
      );
      expect(withTtl).toContain(`TTL ${ttlExpression(2, "week")}`);
      const [withoutTtl] = await issueEventsMigration.statements(fakeDb([]));
      expect(withoutTtl).not.toContain("TTL ");
    }
  });

  it("adds the release column and recreates the engine table only when missing", async () => {
    const current = await eventsReleaseMigration.statements(
      fakeDb([{ name: "release" }], [{ name: "release" }]),
    );
    expect(
      current.some(
        (sql) => sql.startsWith("DROP TABLE IF EXISTS") && sql.includes("nats"),
      ),
    ).toBe(false);
    expect(current.some((sql) => sql.includes("ADD COLUMN release"))).toBe(
      false,
    );

    const old = await eventsReleaseMigration.statements(fakeDb([], []));
    expect(old[0]).toStartWith("DROP TABLE IF EXISTS");
    expect(old.some((sql) => sql.includes("ADD COLUMN release String"))).toBe(
      true,
    );
  });

  it("finishes a flag store copy that an earlier attempt left half done, and renames and copies an old flag store, creating only a missing one", async () => {
    {
      // The first attempt renamed both stores and created the new ones, then
      // failed before copying: each old store is left as `<store>_v1`.
      const statements = await flagTablesMigration.statements(
        fakeDb(
          ...[flagExposures, flagMetrics].map((store) => [
            { name: store.name, sorting_key: "projectId, flagId, userId" },
            { name: `${store.name}_v1`, sorting_key: "recordedAt" },
          ]),
        ),
      );
      for (const store of [flagExposures, flagMetrics]) {
        const old = `${store.name}_v1`;
        expect(statements.some((sql) => sql.startsWith("RENAME"))).toBe(false);
        expect(
          statements.some(
            (sql) => sql.startsWith("INSERT INTO") && sql.includes(`\`${old}\``),
          ),
        ).toBe(true);
        expect(
          statements.some(
            (sql) =>
              sql ===
              `DROP TABLE ${store.qualifiedName.replace(store.name, old)}`,
          ),
        ).toBe(true);
      }
    }
    {
      mock.clearAllMocks();
      const statements = await flagTablesMigration.statements(
        fakeDb(
          [{ name: flagExposures.name, sorting_key: "recordedAt, userId" }],
          [],
        ),
      );
      const about = (store: { name: string }) =>
        statements.filter((sql) => sql.includes(`${store.name}_v1`));
      expect(about(flagExposures).map((sql) => sql.split(" ")[0])).toEqual([
        "RENAME",
        "INSERT",
        "DROP",
      ]);
      expect(about(flagMetrics)).toEqual([]);
    }
  });
});
