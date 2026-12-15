import { expect, test } from "bun:test";

test("the page asks no other origin for its fonts or styles", async () => {
  const rendered = Bun.spawnSync(
    ["bun", "-e", 'import { renderPage } from "./server"; console.log(await (await renderPage("http://localhost/overview", {})).text());'],
    { cwd: import.meta.dir + "/../.." },
  );
  if (rendered.exitCode !== 0) throw new Error(rendered.stderr.toString());
  const html = rendered.stdout.toString();
  expect(html).not.toContain("googleapis");
  expect(html).not.toContain("gstatic");
});
