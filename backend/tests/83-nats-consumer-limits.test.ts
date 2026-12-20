import { expect, test } from "bun:test";

test("the ClickHouse consumers allow only 500 unacknowledged messages, so a lagging ClickHouse holds a bounded backlog", async () => {
  const child = Bun.spawn(["bun", "backend/tests/support/nats-consumer-limits.ts"], { env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
  expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({
    "clickhouse-events": 500,
    "clickhouse-metrics": 500,
    "clickhouse-flag-exposures": 500,
    "clickhouse-flag-metrics": 500,
  });
}, 30000);
