import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { RootLayout } = await import("@/components/root-layout");
const { default: SettingsLayout } = await import("@/routes/settings");
const { clearSession, setSessionTokens } = await import("@/lib/api");

globalThis.fetch = (async () => Response.json([])) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  clearSession();
});

const signIn = (groups: string[]) =>
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups }))}.s` });

const open = (path: string) => {
  const router = createMemoryRouter(
    [
      {
        element: <RootLayout />,
        children: [
          { path: "/", element: <p>projects page</p> },
          { path: "/settings", element: <SettingsLayout />, children: [{ path: "permissions", element: <p>permissions tab</p> }] },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
};

it("shows the settings gear and page to an admin", async () => {
  signIn(["admin"]);
  const router = open("/settings/permissions");
  expect(await screen.findByText("permissions tab")).toBeTruthy();
  expect(screen.getByLabelText("Settings")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/settings/permissions");
});

it("hides the settings gear from a non-admin and sends them away from settings", async () => {
  signIn(["dev"]);
  const router = open("/settings/permissions");
  expect(await screen.findByText("projects page")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/");
  expect(screen.queryByLabelText("Settings")).toBeNull();
  expect(screen.queryByText("permissions tab")).toBeNull();
});

it("lets the settings tabs scroll sideways when they overflow", async () => {
  signIn(["admin"]);
  open("/settings/permissions");
  await screen.findByText("permissions tab");
  const tabs = screen.getByRole("link", { name: "Permissions" }).closest("nav");
  expect(tabs?.className).toContain("overflow-x-auto");
  expect(tabs?.querySelector(".-mb-px")).toBeNull();
});
