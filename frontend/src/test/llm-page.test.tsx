import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { LlmOverview } = await import("@/components/llm-overview");

globalThis.fetch = (async () => Response.json({ data: [] })) as unknown as typeof fetch;

afterEach(cleanup);

it("shows the exporter and score snippets where the data would appear, with no LLM setup tab to find them in, and no latency card that Performance already has", async () => {
  const app = { id: "a1", name: "agent", platform: "ai", publicKey: "pk_test" };
  render(
    <RouterProvider
      router={createMemoryRouter(
        [
          {
            path: "/",
            element: <Outlet context={{ app, updateApp: () => undefined, canWrite: true, crashFree: null }} />,
            children: [{ index: true, element: <LlmOverview /> }],
          },
        ],
        { initialEntries: ["/"] },
      )}
    />,
  );
  expect(await screen.findByText("Connect an exporter")).toBeTruthy();
  expect(screen.getAllByText(/pk_test/).length).toBeGreaterThan(0);
  expect(await screen.findByText("Send scores")).toBeTruthy();
  expect(screen.queryByText(/LLM setup/)).toBeNull();
  expect(screen.queryByText("p95 latency")).toBeNull();
  expect(screen.queryByText("Errors")).toBeNull();
});
