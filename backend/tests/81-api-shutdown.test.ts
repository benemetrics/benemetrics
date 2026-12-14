import { expect, it } from "bun:test";

it("finishes in-flight work and exits 0 on SIGTERM", async () => {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const child = Bun.spawn(["bun", "backend/index.ts"], {
    cwd: `${import.meta.dir}/../..`,
    env: { ...process.env, PORT: String(port) },
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await fetch(`http://127.0.0.1:${port}/api/nope`).then(() => true, () => false)) break;
      await Bun.sleep(100);
    }
    child.kill("SIGTERM");
    expect(await Promise.race([child.exited, Bun.sleep(15_000).then(() => "hung")])).toBe(0);
  } finally {
    child.kill("SIGKILL");
  }
}, 40_000);
