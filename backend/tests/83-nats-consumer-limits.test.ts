import { expect, test } from "bun:test";

async function run(throughput?: string) {
  const child = Bun.spawn(["bun", "backend/tests/support/nats-consumer-limits.ts"], {
    env: { ...process.env, INGEST_THROUGHPUT: throughput },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

const every = (limit: number) => ({
  "clickhouse-events": limit,
  "clickhouse-metrics": limit,
  "clickhouse-flag-exposures": limit,
  "clickhouse-flag-metrics": limit,
});

test("the ClickHouse consumers allow 1000 unacknowledged messages at high throughput and 500 otherwise", async () => {
  const high = await run("high");
  expect(high.code).toBe(0);
  expect(JSON.parse(high.stdout.trim().split("\n").at(-1)!)).toEqual(every(1000));
  const low = await run();
  expect(low.code).toBe(0);
  expect(JSON.parse(low.stdout.trim().split("\n").at(-1)!)).toEqual(every(500));
}, 30000);

test("an unknown INGEST_THROUGHPUT stops the boot instead of being ignored", async () => {
  const bad = await run("turbo");
  expect(bad.code).not.toBe(0);
  expect(bad.stderr).toContain("INGEST_THROUGHPUT");
}, 30000);
