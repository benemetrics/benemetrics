import {
  ClickHouseError,
  ClickHouseLogLevel,
  createClient,
  type ClickHouseClient,
} from "@clickhouse/client";
import { observability } from "../backend/observability";
import { clickhouseConfig, queryConfig } from "./config";
import {
  ClickHouseUnavailableError,
  describeError,
  isTransientChError,
  UserSqlError,
} from "./errors";
import type { Fragment } from "./params";

let client: ClickHouseClient | null = null;

function getClickHouseClient(): ClickHouseClient {
  if (!client) {
    client = createClient({
      url: `http://${clickhouseConfig.host}:${clickhouseConfig.port}`,
      username: clickhouseConfig.user,
      password: clickhouseConfig.password,
      request_timeout: clickhouseConfig.requestTimeoutMs,
      // Columns carry no time zone and reads append `Z` to the times they
      // format, so every session renders and buckets times in UTC.
      clickhouse_settings: { session_timezone: "UTC" },
    });
  }
  return client;
}

let queryClient: ClickHouseClient | null = null;

export async function closeClickHouse(): Promise<void> {
  const current = client;
  const currentQuery = queryClient;
  client = null;
  queryClient = null;
  if (current) await current.close();
  if (currentQuery) await currentQuery.close();
}

export async function chUserQuery(
  scope: { projectId: string; appId: string },
  sql: string,
) {
  queryClient ??= createClient({
    url: `http://${clickhouseConfig.host}:${clickhouseConfig.port}`,
    username: queryConfig.user,
    password: queryConfig.password,
    request_timeout: 30_000,
    log: { level: ClickHouseLogLevel.OFF },
  });
  try {
    const result = await queryClient.query({
      query: `SELECT * FROM (${sql}\n) LIMIT 201`,
      format: "JSON",
      query_id: crypto.randomUUID(),
      clickhouse_settings: {
        SQL_project: scope.projectId,
        SQL_app: scope.appId,
        readonly: "1",
        wait_end_of_query: 1,
      },
    });
    return await result.json<Record<string, unknown>>();
  } catch (error) {
    if (error instanceof ClickHouseError)
      throw new UserSqlError(
        error.message.replace(/\s*\(version [^)]*\)\s*$/, ""),
      );
    throw error;
  }
}

let consecutiveFailures = 0;
let circuitOpenedAt = 0;

export function isClickHouseCircuitOpen(): boolean {
  if (consecutiveFailures < clickhouseConfig.circuit.failures) return false;
  if (Date.now() - circuitOpenedAt >= clickhouseConfig.circuit.cooldownMs) {
    // Half-open: the next request decides whether the circuit closes.
    consecutiveFailures = 0;
    return false;
  }
  return true;
}

async function withChRetry<T>(name: string, operation: () => Promise<T>): Promise<T> {
  if (isClickHouseCircuitOpen()) {
    throw new ClickHouseUnavailableError(
      "the ClickHouse circuit is open; queries fail fast until it closes",
    );
  }

  let lastError: unknown;
  for (
    let attempt = 1;
    attempt <= clickhouseConfig.retry.attempts;
    attempt += 1
  ) {
    try {
      const result = await observability.span(
        { name, op: "db", attributes: { "db.system": "clickhouse" } },
        operation,
      );
      consecutiveFailures = 0;
      return result;
    } catch (err) {
      if (!isTransientChError(err)) throw err;
      lastError = err;
      if (attempt >= clickhouseConfig.retry.attempts) break;
      console.warn(
        `[ClickHouse] Transient error, retrying (${attempt}/${clickhouseConfig.retry.attempts}): ${describeError(err)}`,
      );
      await new Promise((resolve) =>
        setTimeout(resolve, clickhouseConfig.retry.delayMs * attempt),
      );
    }
  }

  consecutiveFailures += 1;
  if (consecutiveFailures >= clickhouseConfig.circuit.failures) {
    circuitOpenedAt = Date.now();
    console.error(
      "[ClickHouse] Circuit opened — queries fail fast until it closes",
    );
  }
  throw lastError;
}

export async function chQuery<T>(fragment: Fragment): Promise<T[]> {
  return withChRetry(fragment.sql, async () =>
    (
      await getClickHouseClient().query({
        query: fragment.sql,
        query_params: fragment.params,
        format: "JSONEachRow",
      })
    ).json<T>(),
  );
}

export async function chCommand(fragment: Fragment): Promise<void> {
  await withChRetry(fragment.sql, () =>
    getClickHouseClient().command({
      query: fragment.sql,
      query_params: fragment.params,
    }),
  );
}

// For non-idempotent migration steps: the caller inspects persisted state
// before retrying instead of repeating a command whose response was lost.
export async function chCommandOnce(fragment: Fragment): Promise<void> {
  const migrationClient = createClient({
    url: `http://${clickhouseConfig.host}:${clickhouseConfig.port}`,
    username: clickhouseConfig.user,
    password: clickhouseConfig.password,
    request_timeout: 0,
    clickhouse_settings: { session_timezone: "UTC" },
  });
  try {
    await migrationClient.command({ query: fragment.sql, query_params: fragment.params });
  } finally {
    await migrationClient.close();
  }
}

interface InsertTarget {
  readonly qualifiedName: string;
}

/**
 * Bulk insert. `JSONEachRow` keeps rows readable in logs and tests; the
 * `best_effort` date parser accepts the ISO timestamps the app produces.
 */
export async function chInsert<T extends object>(
  table: InsertTarget,
  rows: readonly T[],
): Promise<void> {
  if (rows.length === 0) return;
  await withChRetry(`insert ${table.qualifiedName}`, async () => {
    await getClickHouseClient().insert({
      table: table.qualifiedName,
      values: rows,
      format: "JSONEachRow",
      clickhouse_settings: { date_time_input_format: "best_effort" },
    });
  });
}
