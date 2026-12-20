import { expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { observability } from "../backend/observability";
import { listener } from "./self-tracking";
import { ADMIN_HEADERS, startTestServer, waitFor } from "./test-helpers";

const root = join(import.meta.dir, "..");

it("reports a traced request to the listener", async () => {
  const server = await startTestServer();
  await fetch(`${server.baseUrl}/api/projects`, { headers: ADMIN_HEADERS });
  await observability.flush();
  await waitFor(
    async () => listener.transactions(),
    (transactions) => transactions.some((transaction) => transaction.name === "GET /api/projects/"),
  );
  server.stop();
});

async function runFixture(body: string, report = false) {
  const dir = await mkdtemp(join(tmpdir(), "self-tracking-"));
  const file = join(dir, "fixture.test.ts");
  await writeFile(
    file,
    `import { it } from "bun:test";
import { observability } from ${JSON.stringify(join(root, "backend/observability"))};
import { claimErrors } from ${JSON.stringify(join(root, "e2e/self-tracking"))};
it("fixture", async () => { ${body}; await observability.flush(); });`,
  );
  const env = { ...process.env, SELF_TRACKING_LOG: join(dir, "log.jsonl") };
  const child = Bun.spawn(["bun", "test", "--preload", "./e2e/self-tracking.ts", file], {
    cwd: root,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const code = await child.exited;
  const table = report
    ? await new Response(Bun.spawn(["bun", "e2e/self-tracking-report.ts"], { cwd: root, env, stdout: "pipe" }).stdout).text()
    : "";
  await rm(dir, { recursive: true, force: true });
  return { code, output: out + err + table };
}

it("fails a file on an unclaimed error", async () => {
  const { code, output } = await runFixture(`observability.report(new Error("fixture-boom"))`);
  expect(code).not.toBe(0);
  expect(output).toContain("fixture-boom");
});

it("passes a file whose errors are claimed", async () => {
  const { code } = await runFixture(`claimErrors(/fixture-boom/, 1); observability.report(new Error("fixture-boom"))`);
  expect(code).toBe(0);
});

it("fails a file whose claim matches nothing", async () => {
  const { code, output } = await runFixture(`claimErrors(/fixture-boom/, 1)`);
  expect(code).not.toBe(0);
  expect(output).toContain("fixture-boom");
});

it("reports transactions and spans in a performance table", async () => {
  const { code, output } = await runFixture(
    `await observability.traceRequest(new Request("http://unit/api/fixture"), async () => { await observability.span({ name: "select 1", op: "db" }, () => Bun.sleep(2)); return new Response("ok") })`,
    true,
  );
  expect(code).toBe(0);
  expect(output.match(/GET \/api\/fixture/g)).toHaveLength(1);
  expect(output).toContain("p95");
  expect(output).toContain("db");
});
