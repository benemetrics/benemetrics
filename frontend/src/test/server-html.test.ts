import { expect, test } from "bun:test";

test("the page asks no other origin for its fonts or styles", async () => {
  const rendered = Bun.spawnSync(
    ["bun", "-e", 'import { renderPage } from "./server"; console.log(await (await renderPage("http://localhost/overview")).text());'],
    { cwd: import.meta.dir + "/../..", env: { PATH: process.env.PATH ?? "" } },
  );
  if (rendered.exitCode !== 0) throw new Error(rendered.stderr.toString());
  const html = rendered.stdout.toString();
  expect(html).not.toContain("googleapis");
  expect(html).not.toContain("gstatic");
});

test("the page applies the saved theme, or the OS preference, before it paints", async () => {
  const rendered = Bun.spawnSync(
    ["bun", "-e", 'import { renderPage } from "./server"; console.log(await (await renderPage("http://localhost/overview")).text());'],
    { cwd: import.meta.dir + "/../..", env: { PATH: process.env.PATH ?? "" } },
  );
  if (rendered.exitCode !== 0) throw new Error(rendered.stderr.toString());
  const script = /<script>(.*?)<\/script>/.exec(rendered.stdout.toString())![1]!;
  const run = (saved: string | null, osDark: boolean) => {
    const classes = new Set<string>();
    new Function("localStorage", "matchMedia", "document", script)(
      { getItem: () => saved },
      () => ({ matches: osDark }),
      { documentElement: { classList: { add: (name: string) => classes.add(name) } } },
    );
    return classes.has("dark");
  };
  expect(run(null, true)).toBe(true);
  expect(run(null, false)).toBe(false);
  expect(run("dark", false)).toBe(true);
  expect(run("light", true)).toBe(false);
});
