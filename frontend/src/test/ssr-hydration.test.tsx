import { expect, test } from "bun:test";
const rendered = Bun.spawnSync(["bun", "-e", 'import { renderPage } from "./server"; console.log(await (await renderPage("http://localhost/overview")).text());'], { cwd: import.meta.dir + "/../..", env: { PATH: process.env.PATH ?? "" } });
if (rendered.exitCode !== 0) throw new Error(rendered.stderr.toString());
const html = rendered.stdout.toString();
const { GlobalRegistrator } = await import("@happy-dom/global-registrator");
GlobalRegistrator.register({ url: "http://localhost/overview" });
document.write(html.replace(/<link[^>]*>/g, "").replace(/<script[^>]*><\/script>/g, ""));
for (const [, code] of html.matchAll(/<script>([^]*?)<\/script>/g)) (0, eval)(code!);
sessionStorage.setItem("benemetrics.credential", `h.${btoa(JSON.stringify({ name: "Admin", groups: ["admin"] }))}.s`);
globalThis.fetch = (async () => Response.json({ error: "Unavailable" }, { status: 503 })) as unknown as typeof fetch;
const { act, waitFor } = await import("@testing-library/react");
const { hydrateRoot } = await import("react-dom/client");
const { App } = await import("../App");

test("hydrates server markup before displaying the browser session", async () => {
  const errors: unknown[] = [];
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(document.getElementById("root")!, <App />, {
      onRecoverableError: (error) => errors.push(error),
    });
  });
  expect(errors).toEqual([]);
  expect(document.body.textContent).toContain("Admin");
  await waitFor(() => expect(document.body.textContent).toContain("New project"));
  expect(errors).toEqual([]);
  await act(() => root?.unmount());
});
