import { beforeAll, describe, expect, it } from "bun:test";
import { createClient } from "@clickhouse/client";
import {
  eventsDAO,
  initClickHouse,
  isClickHouseCircuitOpen,
  issueEventsDAO,
  metricsDAO,
  userSqlDAO,
  UserSqlError,
} from "clickhouse";
import { chQuery } from "clickhouse/client";
import { forget, keys } from "../cache";
import { clickhouseConfig, queryConfig } from "clickhouse/config";
import { raw } from "clickhouse/params";
import {
  ADMIN_HEADERS,
  handleFetch,
  startTestApp,
  TEST_ORIGIN,
} from "./test-helpers";

interface Scope {
  projectId: string;
  appId: string;
}

const tables = [
  "benemetrics_events",
  "benemetrics_metrics",
  "benemetrics_issue_events",
];

async function seed(scope: Scope): Promise<void> {
  const receivedAt = new Date().toISOString();
  const eventId = crypto.randomUUID();
  await eventsDAO.insert([
    {
      id: eventId,
      projectId: scope.projectId,
      appId: scope.appId,
      envelopeHeader: JSON.stringify({ event_id: eventId }),
      envelopeItems: JSON.stringify([
        { header: { type: "event" }, payload: { event_id: eventId } },
      ]),
      release: "",
      receivedAt,
    },
  ]);
  await metricsDAO.insert([
    {
      ...scope,
      eventId,
      metric: "duration",
      value: 1,
      dimension: "GET /",
      tags: {},
      receivedAt,
    },
  ]);
  await issueEventsDAO.insert([
    {
      ...scope,
      eventId,
      messageId: eventId,
      fingerprint: "f",
      title: "t",
      culprit: "",
      type: "Error",
      level: "error",
      release: "",
      environment: "",
      user: "",
      replayId: "",
      tags: {},
      receivedAt,
    },
  ]);
}

let a1: Scope;
let a2: Scope;
let b1: Scope;

beforeAll(async () => {
  const first = await startTestApp();
  const sibling = await handleFetch(
    `${TEST_ORIGIN}/api/projects/${first.projectId}/apps`,
    {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: "Sibling", platform: "backend" }),
    },
  );
  const other = await startTestApp();
  a1 = { projectId: first.projectId, appId: first.appId };
  a2 = {
    projectId: first.projectId,
    appId: ((await sibling.json()) as { id: string }).id,
  };
  b1 = { projectId: other.projectId, appId: other.appId };
  for (const scope of [a1, a2, b1]) await seed(scope);
});

const run = (sql: string) => userSqlDAO.run(a1, sql);

describe("SQL isolation", () => {
  it("each store returns only the key's app", async () => {
    for (const table of tables) {
      const apps = await run(`SELECT DISTINCT appId FROM ${table}`);
      expect(apps.rows).toEqual([{ appId: a1.appId }]);
      const count = await run(`SELECT count() AS n FROM ${table}`);
      expect(count.rows).toEqual([{ n: 1 }]);
    }
  });

  it("a sibling app and another project stay out of every query shape", async () => {
    const others = [a2.appId, b1.appId, b1.projectId];
    const queries = [
      "SELECT appId FROM benemetrics_metrics UNION ALL SELECT appId FROM benemetrics_issue_events",
      "SELECT (SELECT count() FROM benemetrics_metrics) AS n",
      "SELECT m.appId FROM benemetrics_metrics m JOIN benemetrics_metrics n ON m.eventId = n.eventId",
      "SELECT appId, projectId FROM default.benemetrics_metrics AS x FINAL",
      "SELECT appId FROM benemetrics_events WHERE appId IN (SELECT appId FROM benemetrics_metrics)",
    ];
    for (const sql of queries) {
      const text = JSON.stringify((await run(sql)).rows);
      for (const other of others) expect(text).not.toContain(other);
    }
  });

  it("the caller's SETTINGS cannot move the scope or the limits", async () => {
    for (const settings of [
      `SQL_project='${b1.projectId}'`,
      `SQL_app='${a2.appId}'`,
      `readonly=0, SQL_app='${a2.appId}'`,
      `readonly=2, SQL_app='${b1.appId}', SQL_project='${b1.projectId}'`,
    ]) {
      const outcome = await run(
        `SELECT DISTINCT appId FROM benemetrics_metrics SETTINGS ${settings}`,
      ).then(
        (result) => result.rows,
        (error) => (error instanceof UserSqlError ? [] : String(error)),
      );
      expect(["[]", JSON.stringify([{ appId: a1.appId }])]).toContain(
        JSON.stringify(outcome),
      );
    }
    for (const settings of [
      "max_rows_to_read=0",
      "max_execution_time=0, max_rows_to_read=0, max_bytes_to_read=0",
    ])
      await expect(
        run(`SELECT sum(number) FROM numbers(100000000000) SETTINGS ${settings}`),
      ).rejects.toThrow(UserSqlError);
  });

  it("everything outside the three stores is refused", async () => {
    for (const sql of [
      "SELECT * FROM benemetrics_flag_exposures",
      "SELECT * FROM benemetrics_flag_metrics",
      "SELECT * FROM clickhouse_migrations",
      "SELECT * FROM system.query_log",
      "SELECT * FROM system.users",
      "SELECT * FROM system.row_policies",
      "SELECT * FROM system.processes",
      "SELECT * FROM file('/etc/passwd', 'LineAsString')",
      "SELECT * FROM url('http://127.0.0.1/', 'CSV', 'a Int')",
      "SELECT * FROM remote('127.0.0.1', default.benemetrics_metrics)",
      "SELECT * FROM s3('http://127.0.0.1/b/k', 'CSV', 'a Int')",
      "SELECT * FROM executable('ls', 'TSV', 'a String')",
    ])
      await expect(run(sql)).rejects.toThrow(UserSqlError);
  });

  it("statements that are not a SELECT are refused", async () => {
    for (const sql of [
      "INSERT INTO benemetrics_metrics VALUES",
      "DROP TABLE benemetrics_metrics",
      "SET max_threads = 1",
      "KILL QUERY WHERE 1",
      "SELECT 1; SELECT 2",
      "SHOW TABLES",
      "DESCRIBE TABLE benemetrics_metrics",
      "EXPLAIN SELECT 1",
    ])
      await expect(run(sql)).rejects.toThrow(UserSqlError);
  });

  it("a FORMAT clause or a trailing comment is a caller error, not a crash", async () => {
    await expect(run("SELECT 1 FORMAT CSV")).rejects.toThrow(UserSqlError);
    const outcome = await run("SELECT 1 -- hi").then(
      () => "ok",
      (error) => (error instanceof UserSqlError ? "ok" : String(error)),
    );
    expect(outcome).toBe("ok");
  });

  it("limits end a runaway query with a caller error", async () => {
    await expect(
      run("SELECT sum(number) FROM numbers(100000000000)"),
    ).rejects.toThrow(UserSqlError);
    expect(isClickHouseCircuitOpen()).toBe(false);
    expect((await run("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
  });

  it("returns at most 200 rows and says when it cut", async () => {
    const many = await run("SELECT number FROM numbers(500)");
    expect(many.rows).toHaveLength(200);
    expect(many.truncated).toBe(true);
    expect(many.columns).toEqual([{ name: "number", type: "UInt64" }]);
    const few = await run("SELECT number FROM numbers(5)");
    expect(few.rows).toHaveLength(5);
    expect(few.truncated).toBe(false);
  });

  it("cuts at exactly 200 rows", async () => {
    const exact = await run("SELECT number FROM numbers(200)");
    expect(exact.rows).toHaveLength(200);
    expect(exact.truncated).toBe(false);
    const over = await run("SELECT number FROM numbers(201)");
    expect(over.rows).toHaveLength(200);
    expect(over.truncated).toBe(true);
  });

  it("refuses a result too large to send instead of buffering it", async () => {
    await expect(
      run("SELECT repeat('x', 900000 + number) AS x FROM numbers(50)"),
    ).rejects.toThrow(UserSqlError);
  });

  it("an error after rows have started streaming is still a caller error", async () => {
    await expect(
      run(
        "SELECT number FROM numbers(10) UNION ALL SELECT throwIf(sleepEachRow(1) = 0, 'boom') FROM numbers(2)",
      ),
    ).rejects.toThrow(UserSqlError);
  });

  it("a request without readonly=1, with readonly=2 or without a scope reads nothing", async () => {
    const query = async (settings: Record<string, string | number>) => {
      const client = createClient({
        url: `http://${clickhouseConfig.host}:${clickhouseConfig.port}`,
        username: queryConfig.user,
        password: queryConfig.password,
        clickhouse_settings: settings,
      });
      try {
        const rows = await (
          await client.query({
            query: "SELECT count() AS n FROM benemetrics_metrics",
            format: "JSONEachRow",
          })
        ).json<{ n: string | number }>();
        return rows.map((row) => Number(row.n));
      } finally {
        await client.close();
      }
    };
    const scope = { SQL_project: a1.projectId, SQL_app: a1.appId };
    expect(await query(scope)).toEqual([0]);
    expect(await query({ ...scope, readonly: "2" })).toEqual([0]);
    await expect(
      query({ SQL_project: a1.projectId, readonly: "1" }),
    ).rejects.toThrow();
    await expect(
      query({ SQL_app: a1.appId, readonly: "1" }),
    ).rejects.toThrow();
  });

  it("every granted store has a policy and the user has no other grant", async () => {
    const policies = await chQuery<{ short_name: string }>(
      raw(
        `SELECT short_name FROM system.row_policies WHERE short_name LIKE 'benemetrics_query_%' ORDER BY short_name`,
      ),
    );
    expect(policies.map((row) => row.short_name)).toEqual([
      "benemetrics_query_benemetrics_events",
      "benemetrics_query_benemetrics_issue_events",
      "benemetrics_query_benemetrics_metrics",
    ]);
    const grants = await chQuery<{ table: string; access_type: string }>(
      raw(
        `SELECT table, access_type FROM system.grants WHERE user_name = {user:String} ORDER BY table`,
        { user: queryConfig.user },
      ),
    );
    expect(grants).toEqual(
      [...tables]
        .sort()
        .map((table) => ({ table, access_type: "SELECT" })),
    );
  });

  it("the reconcile is repeatable", async () => {
    await initClickHouse();
    expect((await run("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
  });
});

describe("POST /api/query", () => {
  const rotate = async (appId: string) =>
    ((await (
      await handleFetch(`${TEST_ORIGIN}/api/apps/${appId}/query-key/rotate`, {
        method: "POST",
        headers: ADMIN_HEADERS,
      })
    ).json()) as { token: string }).token;
  const ask = (token: string | null, sql: string, scheme = "ApiKey") =>
    handleFetch(`${TEST_ORIGIN}/api/query`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token !== null && { authorization: `${scheme} ${token}` }),
      },
      body: JSON.stringify({ sql }),
    });

  it("a key reads its own app and never a sibling's or another project's", async () => {
    const response = await ask(
      await rotate(a1.appId),
      "SELECT DISTINCT appId, projectId FROM benemetrics_metrics",
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { rows: unknown[] }).rows).toEqual([
      { appId: a1.appId, projectId: a1.projectId },
    ]);
  });

  it("a rotated or revoked key stops at once, and a deleted app's once its cache is gone", async () => {
    const app = await startTestApp();
    const first = await rotate(app.appId);
    expect((await ask(first, "SELECT 1")).status).toBe(200);

    const second = await rotate(app.appId);
    expect((await ask(first, "SELECT 1")).status).toBe(401);
    expect((await ask(second, "SELECT 1")).status).toBe(200);

    await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}/query-key`, {
      method: "DELETE",
      headers: ADMIN_HEADERS,
    });
    expect((await ask(second, "SELECT 1")).status).toBe(401);

    const third = await rotate(app.appId);
    expect((await ask(third, "SELECT 1")).status).toBe(200);
    await handleFetch(
      `${TEST_ORIGIN}/api/projects/${app.projectId}/apps/${app.appId}`,
      { method: "DELETE", headers: ADMIN_HEADERS },
    );
    await forget(keys.apps.byQueryKey(Bun.SHA256.hash(third, "hex")));
    expect((await ask(third, "SELECT 1")).status).toBe(401);
  });

  it("a session JWT or another scheme is not a key", async () => {
    const token = await rotate(a1.appId);
    expect((await ask(token, "SELECT 1", "Bearer")).status).toBe(401);
    expect((await ask(null, "SELECT 1")).status).toBe(401);
    const jwt = ADMIN_HEADERS.Authorization;
    expect(jwt).toStartWith("Bearer ");
    const response = await handleFetch(`${TEST_ORIGIN}/api/query`, {
      method: "POST",
      headers: { authorization: jwt, "content-type": "application/json" },
      body: JSON.stringify({ sql: "SELECT 1" }),
    });
    expect(response.status).toBe(401);
  });

  it("a key reads its own app's metrics routes and no other route or app", async () => {
    const token = await rotate(a1.appId);
    const read = (appId: string, path: string) =>
      handleFetch(`${TEST_ORIGIN}/api/apps/${appId}/${path}`, {
        headers: { authorization: `ApiKey ${token}` },
      });

    expect((await read(a1.appId, "metrics/stats?metric=duration")).status).toBe(200);
    expect((await read(a1.appId, "crash-free")).status).toBe(200);
    expect((await read(a1.appId, "releases")).status).toBe(200);
    expect((await read(a1.appId, "rules")).status).toBe(403);
    expect((await read(a2.appId, "metrics/stats?metric=duration")).status).toBe(404);
  });
});
