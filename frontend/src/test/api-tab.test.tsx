import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen, within } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: ApiPage } = await import("@/routes/projects.$projectId.apps.$appId.api");

globalThis.fetch = (async (_path: string) =>
  Response.json({ tokenPrefix: "bmq_1234", lastUsedAt: null })) as typeof fetch;

afterEach(cleanup);

const endpoint = (route: string) => screen.getByText(`GET ${route}`).closest("details")!;

const open = () => {
  const context = { app: { id: "a1", name: "worker" }, updateApp: () => {}, canWrite: true };
  const router = createMemoryRouter(
    [
      {
        element: <Outlet context={context} />,
        children: [{ path: "/projects/:projectId/apps/:appId/api", element: <ApiPage /> }],
      },
    ],
    { initialEntries: ["/projects/p/apps/a1/api"] },
  );
  render(<RouterProvider router={router} />);
};

it("manages the app's key beside its documentation", async () => {
  open();
  expect(await screen.findByText("bmq_1234…")).toBeTruthy();
  expect(screen.getByRole("heading", { name: /Authentication/ })).toBeTruthy();
});

it("documents every readable route with the app's own URL", async () => {
  open();
  await screen.findByText("bmq_1234…");

  for (const route of [
    "/metrics/stats",
    "/metrics/series",
    "/metrics/breakdown",
    "/crash-free",
    "/releases",
    "/releases/totals",
    "/measurements",
  ]) {
    const section = endpoint(route);
    expect(within(section).getByLabelText("Request").textContent).toContain(
      `http://localhost/api/apps/a1${route}`,
    );
    expect(within(section).getByLabelText("Response").textContent).toContain("{");
  }
});

it("collapses every endpoint until it is opened", async () => {
  open();
  await screen.findByText("bmq_1234…");
  const details = endpoint("/releases");
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")?.textContent).toContain("GET /releases");
  expect(document.querySelectorAll("details")).toHaveLength(7);
  expect([...document.querySelectorAll("details")].some((one) => one.open)).toBe(false);
});

it("explains the parameters of the metric reads and what a key cannot do", async () => {
  open();
  await screen.findByText("bmq_1234…");

  const series = endpoint("/metrics/series");
  for (const name of ["metric", "dimension", "from", "to", "stepSeconds", "top"])
    expect(within(series).getByText(name)).toBeTruthy();
  const stats = endpoint("/metrics/stats");
  expect(within(stats).getByText(/7 days/)).toBeTruthy();
  expect(screen.getByText(/403/)).toBeTruthy();
});
