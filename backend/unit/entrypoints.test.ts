import { expect, test } from "bun:test";

test("every bundled entrypoint loads the arktype config before anything that defines a schema", async () => {
  const build = await Bun.file("scripts/build.ts").text();
  const entries = [...build.match(/entrypoints: \[(.*?)\]/s)![1]!.matchAll(/"\.\/([^"]+)"/g)].map((match) => match[1]!);
  expect(entries.length).toBeGreaterThan(1);
  for (const entry of entries) {
    const first = (await Bun.file(entry).text()).split("\n").find((line) => line && !line.startsWith("//"));
    expect([entry, first]).toEqual([entry, 'import "./arktype-config";']);
  }
});
