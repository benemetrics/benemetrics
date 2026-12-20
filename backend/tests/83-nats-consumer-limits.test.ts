import { expect, test } from "bun:test";

async function run(backlogMb?: string) {
  const child = Bun.spawn(["bun", "backend/tests/support/nats-consumer-limits.ts"], {
    env: { ...process.env, INGEST_BACKLOG_MB: backlogMb },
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

test("the ClickHouse consumers get as many unacknowledged messages as the backlog budget holds, 1024 MB by default", async () => {
  for (const [budget, messages] of [[undefined, 1024], ["32", 500], ["4096", 4096]] as const) {
    const result = await run(budget);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout.trim().split("\n").at(-1)!)).toEqual(every(messages));
  }
}, 60000);

test("an INGEST_BACKLOG_MB that is not a positive number stops the boot instead of being ignored", async () => {
  for (const budget of ["abc", "0", "-5"]) {
    const result = await run(budget);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("INGEST_BACKLOG_MB");
  }
}, 60000);
