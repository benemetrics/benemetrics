import { expect, test } from "bun:test";

test("NATS source reconciliation resumes after interruption without losing queued events", async () => {
  const child = Bun.spawn(["bun", "backend/tests/support/nats-credential-reconcile.ts"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
  expect(stdout).toContain("reconciliation recovered queued events");
}, 30000);
