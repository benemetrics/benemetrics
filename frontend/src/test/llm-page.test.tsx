import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { LlmOverview } = await import("@/components/llm-overview");

const groups: string[] = [];
const costly = {
  traceId: "t1", spanId: "s1", parentSpanId: "", kind: "generation", name: "chat gpt-4o", model: "gpt-4o",
  provider: "openai", inputTokens: 1000, outputTokens: 200, cachedTokens: 0, reasoningTokens: 0, costUsd: 4.5,
  latencyMs: 1500, status: "ok", errorType: "", userId: "", sessionId: "", release: "", environment: "",
  feature: "", source: "", finishReason: "", flags: {}, startedAt: new Date().toISOString(), scores: [],
};
const sorts: (string | null)[] = [];
globalThis.fetch = (async (input: Request | string) => {
  const url = new URL(typeof input === "string" ? input : input.url, "http://localhost");
  const groupBy = url.searchParams.get("groupBy");
  if (url.pathname.endsWith("/usage")) groups.push(groupBy ?? "");
  if (url.pathname.endsWith("/calls")) {
    sorts.push(url.searchParams.get("sort"));
    return Response.json({ data: url.searchParams.get("sort") === "cost" ? [costly] : [], nextCursor: null });
  }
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
  expect(screen.queryByText(/no built-in price/)).toBeNull();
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

it("lists the costliest calls of the window under the chart, each linking to its trace", async () => {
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
  expect(await screen.findByText("Most expensive calls")).toBeTruthy();
  const row = await screen.findByText("chat gpt-4o");
  expect(row.closest("a")?.getAttribute("href")).toContain("/traces/t1");
  expect(screen.getByText("$4.50")).toBeTruthy();
  expect(sorts).toContain("cost");
});

it("moves the calls to the Traces tab: a picked usage row links to them, and the page lists none itself", async () => {
  const served = globalThis.fetch;
  globalThis.fetch = (async (input: Request | string) => {
    const url = new URL(typeof input === "string" ? input : input.url, "http://localhost");
    return url.pathname.endsWith("/usage") && url.searchParams.get("groupBy") === "model"
      ? Response.json({
          data: [{ key: "gpt-4o", calls: 3, inputTokens: 10, outputTokens: 5, cachedTokens: 0, reasoningTokens: 0, costUsd: 0.12, errors: 0, p50: 1, p95: 2 }],
        })
      : served(input);
  }) as unknown as typeof fetch;
  const app = { id: "a1", name: "agent", platform: "ai", publicKey: "pk_test" };
  render(
    <RouterProvider
      router={createMemoryRouter(
        [
          {
            path: "/projects/:projectId/apps/:appId",
            element: <Outlet context={{ app, updateApp: () => undefined, canWrite: true, crashFree: null }} />,
            children: [{ index: true, element: <LlmOverview /> }],
          },
        ],
        { initialEntries: ["/projects/p/apps/a1"] },
      )}
    />,
  );
  await screen.findByText("Most expensive calls");
  expect(screen.queryByRole("heading", { name: "Calls" })).toBeNull();
  expect(screen.queryByRole("link", { name: "View calls" })).toBeNull();
  const modelRow = await screen.findByRole("button", { name: "gpt-4o" });
  fireEvent.click(modelRow);
  const link = await screen.findByRole("link", { name: "View calls" });
  expect(link.getAttribute("href")).toBe("/projects/p/apps/a1/traces?model=gpt-4o&window=24h");
  globalThis.fetch = served;
});
