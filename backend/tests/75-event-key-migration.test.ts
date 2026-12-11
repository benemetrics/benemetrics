import { expect, it } from "bun:test";

it("preserves events, projections and retention through interrupted event-key migration", async () => {
  const child = Bun.spawn(["bun", "backend/tests/support/event-key-migration-check.ts"], {
    cwd: process.cwd(),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [output, error, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ code, error }).toEqual({ code: 0, error: "" });
  expect(output).toContain("recovery point 11 after passed");
}, 120000);

it("stores NATS messages published while the event source is detached", async () => {
  const child = Bun.spawn(["bun", "backend/tests/support/event-key-nats-check.ts"], {
    cwd: process.cwd(), stdout: "pipe", stderr: "pipe",
  });
  const [output, error, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  expect({ code, error }).toEqual({ code: 0, error: "" });
  expect(output).toContain("message published while source detached reached the rebuilt table");
}, 30000);
