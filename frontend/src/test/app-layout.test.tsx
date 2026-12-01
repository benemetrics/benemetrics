import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// The DOM must exist before React Testing Library loads.
GlobalRegistrator.register({ url: "http://localhost/" });
const { act, cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { default: AppLayout } = await import("@/routes/projects.$projectId.apps.$appId");

const app = (id: string) => ({
  id,
  projectId: "p",
  name: `app ${id}`,
  platform: "javascript",
  publicKey: "k",
  logConfig: null,
  scrapeConfig: null,
  updatedAt: new Date().toISOString(),
});

const routes: Record<string, unknown> = {
  "GET /api/projects/p": { id: "p", name: "project" },
  "GET /api/apps/a1": app("a1"),
  "GET /api/apps/a2": app("a2"),
  "GET /api/apps/a1/source-map-token": {
    id: "t",
    appId: "a1",
    tokenPrefix: "smt_1234",
    lastUsedAt: null,
  },
  "GET /api/apps/a2/source-map-token": {
    id: "t",
    appId: "a2",
    tokenPrefix: "smt_5678",
    lastUsedAt: null,
  },
  "POST /api/apps/a1/source-map-token/rotate": { token: "smt_secret_of_a1" },
};

globalThis.fetch = (async (path: string, init?: RequestInit) =>
  Response.json(routes[`${init?.method ?? "GET"} ${path}`])) as typeof fetch;

afterEach(cleanup);

it("does not show an app's freshly rotated token on another app", async () => {
  const router = createMemoryRouter(
    [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
    { initialEntries: ["/projects/p/apps/a1"] },
  );
  render(<RouterProvider router={router} />);

  fireEvent.click(await screen.findByLabelText("Rotate source map token"));
  fireEvent.click(await screen.findByRole("button", { name: "Rotate token" }));
  expect(await screen.findByText("smt_secret_of_a1")).toBeTruthy();

  await act(() => router.navigate("/projects/p/apps/a2"));
  await screen.findByText("smt_5678…");
  expect(screen.queryByText("smt_secret_of_a1")).toBeNull();
});
