import { afterEach, expect, test } from "bun:test";

const saved = {
  NODE_ENV: process.env.NODE_ENV,
  CLICKHOUSE_NATS_PASSWORD: process.env.CLICKHOUSE_NATS_PASSWORD,
  CLICKHOUSE_QUERY_PASSWORD: process.env.CLICKHOUSE_QUERY_PASSWORD,
};

const load = (copy: string) =>
  import(`clickhouse/config?${copy}`) as Promise<
    typeof import("clickhouse/config")
  >;

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("production refuses to start with the development NATS password", async () => {
  process.env.NODE_ENV = "production";
  delete process.env.CLICKHOUSE_NATS_PASSWORD;
  await expect(load("production-unset")).rejects.toThrow(
    "CLICKHOUSE_NATS_PASSWORD is required in production",
  );
});

test("production uses the NATS password it is given", async () => {
  process.env.NODE_ENV = "production";
  process.env.CLICKHOUSE_NATS_PASSWORD = "from-the-secret";
  process.env.CLICKHOUSE_QUERY_PASSWORD = "query-secret";
  const { natsEngineConfig } = await load("production-set");
  expect(natsEngineConfig.password).toBe("from-the-secret");
});

test("development keeps the development NATS password", async () => {
  process.env.NODE_ENV = "development";
  delete process.env.CLICKHOUSE_NATS_PASSWORD;
  const { natsEngineConfig } = await load("development");
  expect(natsEngineConfig.password).toBe("sentries-dev-internal-pass");
});

test("production refuses to start without the query password", async () => {
  process.env.NODE_ENV = "production";
  process.env.CLICKHOUSE_NATS_PASSWORD = "from-the-secret";
  delete process.env.CLICKHOUSE_QUERY_PASSWORD;
  await expect(load("query-unset")).rejects.toThrow(
    "CLICKHOUSE_QUERY_PASSWORD is required in production",
  );
});

test("production uses the query password it is given", async () => {
  process.env.NODE_ENV = "production";
  process.env.CLICKHOUSE_NATS_PASSWORD = "from-the-secret";
  process.env.CLICKHOUSE_QUERY_PASSWORD = "from-the-secret";
  const { queryConfig } = await load("query-set");
  expect(queryConfig).toEqual({
    user: "benemetrics_query",
    password: "from-the-secret",
  });
});

test("development keeps the development query password", async () => {
  process.env.NODE_ENV = "development";
  delete process.env.CLICKHOUSE_QUERY_PASSWORD;
  const { queryConfig } = await load("query-development");
  expect(queryConfig.password).toBe("benemetrics-dev-query-pass");
});
