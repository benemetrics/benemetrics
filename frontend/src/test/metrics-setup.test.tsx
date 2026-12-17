import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: MetricsSetupPage } = await import("@/routes/projects.$projectId.apps.$appId.metrics-setup");

afterEach(cleanup);

it("shows the push URL with a curl example next to the scrape target", () => {
  const context = {
    app: { id: "a1", name: "worker", publicKey: "abc123", scrapeConfig: null },
    updateApp: () => {},
    canWrite: true,
  };
  const router = createMemoryRouter(
    [
      {
        element: <Outlet context={context} />,
        children: [{ path: "/projects/:projectId/apps/:appId/metrics-setup", element: <MetricsSetupPage /> }],
      },
    ],
    { initialEntries: ["/projects/p/apps/a1/metrics-setup"] },
  );
  render(<RouterProvider router={router} />);

  expect(screen.getByRole("heading", { name: /Push metrics/ })).toBeTruthy();
  const example = screen.getByLabelText("Push example").textContent;
  expect(example).toContain("curl");
  expect(example).toContain("http://localhost/api/1/metrics?sentry_key=abc123");
});
