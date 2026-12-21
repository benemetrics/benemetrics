import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: PerformancePage } = await import(
  "@/routes/projects.$projectId.apps.$appId.performance"
);

globalThis.fetch = (async (path: string) => {
  const url = new URL(path, "http://localhost");
  if (url.pathname.endsWith("/events/live")) return new Response(new ReadableStream());
  if (url.pathname.endsWith("/metric-cards")) return Response.json([]);
  return Response.json(url.pathname.includes("/series") ? { points: [] } : { data: [] });
}) as unknown as typeof fetch;

afterEach(cleanup);

const open = (platform: string) =>
  render(
    <RouterProvider
      router={createMemoryRouter(
        [
          {
            path: "/",
            element: (
              <Outlet
                context={{
                  app: { id: "a1", name: "agent", platform, publicKey: "pk_test" },
                  updateApp: () => undefined,
                  canWrite: true,
                  crashFree: null,
                }}
              />
            ),
            children: [{ index: true, element: <PerformancePage /> }],
          },
        ],
        { initialEntries: ["/"] },
      )}
    />,
  );

it("shows the LLM usage under the performance of an ai app", async () => {
  open("ai");
  expect(await screen.findByText("Usage by")).toBeTruthy();
  expect(await screen.findByText("Connect an exporter")).toBeTruthy();
});

it("leaves the LLM usage out of the performance of any other app", async () => {
  open("backend");
  await screen.findByText(/No transaction metrics/);
  expect(screen.queryByText("Usage by")).toBeNull();
});
