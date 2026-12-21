import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { LlmOverview } = await import("@/components/llm-overview");

const groups: string[] = [];
globalThis.fetch = (async (input: Request | string) => {
  const url = new URL(typeof input === "string" ? input : input.url, "http://localhost");
  const groupBy = url.searchParams.get("groupBy");
  if (url.pathname.endsWith("/usage")) groups.push(groupBy ?? "");
  const now = new Date();
  const key =
    groupBy === "hour"
      ? `${now.toISOString().slice(0, 13)}:00:00Z`
      : groupBy === "day"
        ? now.toISOString().slice(0, 10)
        : "";
  return Response.json({
    data:
      groupBy === "hour" || groupBy === "day"
        ? [{ key, calls: 3, inputTokens: 10, outputTokens: 5, cachedTokens: 0, reasoningTokens: 0, costUsd: 0.12, errors: 0, p50: 1, p95: 2 }]
        : [],
  });
}) as unknown as typeof fetch;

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

it("charts the cost per hour for a short window and per day for 30 days", async () => {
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
  expect(await screen.findByText("Cost per hour")).toBeTruthy();
  expect(await screen.findByLabelText(/\$0\.12 · 3 calls/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Time window"), { target: { value: "30d" } });
  expect(await screen.findByText("Cost per day")).toBeTruthy();
  await waitFor(() => expect(groups).toContain("day"));
});
