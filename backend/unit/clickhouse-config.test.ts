import { afterEach, expect, test } from "bun:test";

const saved = {
  NODE_ENV: process.env.NODE_ENV,
  CLICKHOUSE_NATS_PASSWORD: process.env.CLICKHOUSE_NATS_PASSWORD,
};

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("production refuses to start with the development NATS password", async () => {
  process.env.NODE_ENV = "production";
  delete process.env.CLICKHOUSE_NATS_PASSWORD;
  await expect(import("clickhouse/config?production-unset")).rejects.toThrow(
    "CLICKHOUSE_NATS_PASSWORD is required in production",
  );
});

test("production uses the NATS password it is given", async () => {
  process.env.NODE_ENV = "production";
  process.env.CLICKHOUSE_NATS_PASSWORD = "from-the-secret";
  const { natsEngineConfig } = await import("clickhouse/config?production-set");
  expect(natsEngineConfig.password).toBe("from-the-secret");
});

test("development keeps the development NATS password", async () => {
  process.env.NODE_ENV = "development";
  delete process.env.CLICKHOUSE_NATS_PASSWORD;
  const { natsEngineConfig } = await import("clickhouse/config?development");
  expect(natsEngineConfig.password).toBe("sentries-dev-internal-pass");
});
