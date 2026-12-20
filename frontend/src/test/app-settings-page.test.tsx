import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: SettingsPage } = await import("@/routes/projects.$projectId.apps.$appId.settings");
const { setSessionTokens } = await import("@/lib/api");

setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: ["admin"] }))}.s` });
globalThis.fetch = (async () =>
  Response.json({ tokenPrefix: "smt_1234", lastUsedAt: null })) as unknown as typeof fetch;

afterEach(cleanup);

const open = (platform: string, canWrite = true) => {
  const app = { id: "a1", name: "web", platform, repoUrl: "https://github.com/acme/shop", repoBranch: "main" };
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <Outlet context={{ app, updateApp: () => undefined, canWrite, crashFree: null }} />,
        children: [{ index: true, element: <SettingsPage /> }],
      },
    ],
    { initialEntries: ["/"] },
  );
  render(<RouterProvider router={router} />);
};

it("shows the repository and the source map token of a frontend app", async () => {
  open("frontend");
  expect((await screen.findByLabelText<HTMLInputElement>("Repository URL")).value).toBe("https://github.com/acme/shop");
  expect(screen.getByLabelText<HTMLInputElement>("Branch").value).toBe("main");
  expect(await screen.findByText("Source map token")).toBeTruthy();
  expect(await screen.findByText("smt_1234…")).toBeTruthy();
});

it("shows only the repository for a service app, which uploads no source maps", async () => {
  open("service");
  await screen.findByLabelText("Repository URL");
  expect(screen.queryByText("Source map token")).toBeNull();
});

it("lets an admin save the repository even without write access to the project", async () => {
  open("frontend", false);
  const url = await screen.findByLabelText("Repository URL");
  expect(url.closest("fieldset")?.disabled).toBe(false);
  expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
});
