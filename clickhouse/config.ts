// The `CH_CLIKE_*` names are the historical ones; the correctly spelled
// `CH_CLICKHOUSE_*` variants are accepted too so the typo cannot silently
// disable the retry/circuit behavior.

function readString(
  names: string | readonly string[],
  fallback: string,
): string {
  for (const name of typeof names === "string" ? [names] : names) {
    const value = process.env[name];
    if (value !== undefined && value !== "") return value;
  }
  return fallback;
}

function readNumber(
  names: string | readonly string[],
  fallback: number,
): number {
  for (const name of typeof names === "string" ? [names] : names) {
    const raw = process.env[name];
    if (raw === undefined || raw === "") continue;
    const value = Number(raw);
    if (Number.isFinite(value)) return value;
  }
  return fallback;
}

interface RetryConfig {
  attempts: number;
  delayMs: number;
}

interface CircuitConfig {
  failures: number;
  cooldownMs: number;
}

interface ClickHouseConfig {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
  requestTimeoutMs: number;
  retry: RetryConfig;
  circuit: CircuitConfig;
  init: RetryConfig;
}

export const clickhouseConfig: ClickHouseConfig = {
  host: readString("CLICKHOUSE_HOST", "localhost"),
  port: readString("CLICKHOUSE_PORT", "8123"),
  user: readString("CLICKHOUSE_USER", "default"),
  password: readString("CLICKHOUSE_PASSWORD", ""),
  database: readString("CLICKHOUSE_DATABASE", "default"),
  requestTimeoutMs: readNumber("CH_REQUEST_TIMEOUT_MS", 5000),
  retry: {
    attempts: readNumber(
      ["CH_CLIKE_RETRY_ATTEMPTS", "CH_CLICKHOUSE_RETRY_ATTEMPTS"],
      3,
    ),
    delayMs: readNumber(
      ["CH_CLIKE_RETRY_DELAY_MS", "CH_CLICKHOUSE_RETRY_DELAY_MS"],
      200,
    ),
  },
  circuit: {
    failures: readNumber(
      ["CH_CLIKE_CIRCUIT_FAILURES", "CH_CLICKHOUSE_CIRCUIT_FAILURES"],
      5,
    ),
    cooldownMs: readNumber(
      ["CH_CLIKE_CIRCUIT_COOLDOWN_MS", "CH_CLICKHOUSE_CIRCUIT_COOLDOWN_MS"],
      30_000,
    ),
  },
  init: {
    attempts: readNumber("INIT_RETRY_ATTEMPTS", 5),
    delayMs: readNumber("INIT_RETRY_DELAY_MS", 1000),
  },
};

// The NATS engine tables attach to the stream by configuration. These are the
// INTERNAL user's credentials — ClickHouse connects to NATS itself, so the URL
// must be reachable from the ClickHouse process, not from the API.
export interface NatsEngineConfig {
  url: string;
  user: string;
  password: string;
  stream: string;
}

if (
  process.env.NODE_ENV === "production" &&
  !process.env.CLICKHOUSE_NATS_PASSWORD
)
  throw new Error("CLICKHOUSE_NATS_PASSWORD is required in production");

export const natsEngineConfig: NatsEngineConfig = {
  url: readString("CLICKHOUSE_NATS_URL", "nats:4222"),
  user: readString("CLICKHOUSE_NATS_USER", "sentries-internal"),
  password: readString(
    "CLICKHOUSE_NATS_PASSWORD",
    "sentries-dev-internal-pass",
  ),
  stream: readString("CLICKHOUSE_NATS_STREAM", "CONSUMERS"),
};

if (
  process.env.NODE_ENV === "production" &&
  !process.env.CLICKHOUSE_QUERY_PASSWORD
)
  throw new Error("CLICKHOUSE_QUERY_PASSWORD is required in production");

export const queryConfig = {
  user: "benemetrics_query",
  password: readString("CLICKHOUSE_QUERY_PASSWORD", "benemetrics-dev-query-pass"),
};
