import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: TracesPage } = await import("@/routes/projects.$projectId.apps.$appId.traces");
const { default: EventsPage } = await import("@/routes/projects.$projectId.apps.$appId.events");
const { setSessionTokens } = await import("@/lib/api");

const call = (spanId: string, name: string) => ({
  traceId: `t-${spanId}`, spanId, parentSpanId: "", kind: "generation", name, model: "gpt-4o", provider: "openai",
  inputTokens: 1000, outputTokens: 200, cachedTokens: 0, reasoningTokens: 0, costUsd: 0.5, latencyMs: 1500,
  status: "ok", errorType: "", userId: "", sessionId: "", release: "2.0.0", environment: "", feature: "",
  source: "", finishReason: "", flags: {}, startedAt: new Date().toISOString(),
});
const requested: URL[] = [];
globalThis.fetch = (async (input: Request | string) => {
  const url = new URL(typeof input === "string" ? input : input.url, "http://localhost");
  requested.push(url);
  if (url.pathname.endsWith("/llm/scores"))
    return Response.json({
      data: [{ traceId: "t-s1", spanId: "s1", name: "review", source: "human", value: 1, label: "true", comment: "" }],
      nextCursor: null,
    });
  if (url.pathname.endsWith("/llm/calls"))
    return url.searchParams.get("cursor")
      ? Response.json({ data: [call("s3", "chat third")], nextCursor: null })
      : Response.json({ data: [call("s1", "chat first"), call("s2", "chat second")], nextCursor: "next" });
  return Response.json({ data: [], nextCursor: null });
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  requested.length = 0;
});

const callRequests = () => requested.filter(({ pathname }) => pathname.endsWith("/llm/calls"));

function show(platform: string, search = "", page: "traces" | "events" = "traces") {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId/apps/:appId",
        element: <Outlet context={{ app: { id: "a1", name: "agent", platform }, canWrite: true, crashFree: null }} />,
        children: [
          { path: "traces", element: <TracesPage /> },
          { path: "events", element: <EventsPage /> },
        ],
      },
    ],
    { initialEntries: [`/projects/p/apps/a1/${page}${search}`] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

it("lists an ai app's calls on its Traces tab, each linking to its details, and pages through them", async () => {
  show("ai");
  const row = await screen.findByText("chat first");
  expect(row.closest("a")?.getAttribute("href")).toBe("/projects/p/apps/a1/traces/t-s1");
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByText("chat third")).toBeTruthy();
  expect(callRequests().at(-1)!.searchParams.get("cursor")).toBe("next");
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
});

it("shows each call's scores, read from the scores route for the traces on the page", async () => {
  show("ai");
  const row = (await screen.findByText("chat first")).closest("a")!;
  await waitFor(() => expect(row.textContent).toContain("human"));
  expect((await screen.findByText("chat second")).closest("a")!.textContent).not.toContain("human");
  const scoreRequests = requested.filter(({ pathname }) => pathname.endsWith("/llm/scores"));
  expect(scoreRequests.at(-1)!.searchParams.getAll("traceIds").join(",").split(",").sort()).toEqual(["t-s1", "t-s2"]);
});

it("reads the last 24 hours, narrowed by the filters of the address, which can be removed or changed", async () => {
  show("ai", "?model=gpt-4o&release=2.0.0");
  await screen.findByText("chat first");
  const first = callRequests()[0]!.searchParams;
  expect(first.get("model")).toBe("gpt-4o");
  expect(first.get("release")).toBe("2.0.0");
  expect(Date.now() - Date.parse(first.get("from")!)).toBeGreaterThan(86_000_000);
  expect(Date.now() - Date.parse(first.get("from")!)).toBeLessThan(87_000_000);

  fireEvent.click(screen.getByRole("button", { name: /model: gpt-4o/ }));
  await waitFor(() => expect(callRequests().at(-1)!.searchParams.has("model")).toBe(false));
  expect(callRequests().at(-1)!.searchParams.get("release")).toBe("2.0.0");

  fireEvent.change(screen.getByLabelText("Call status"), { target: { value: "error" } });
  await waitFor(() => expect(callRequests().at(-1)!.searchParams.get("status")).toBe("error"));

  fireEvent.change(screen.getByLabelText("Call review"), { target: { value: "false" } });
  await waitFor(() => expect(callRequests().at(-1)!.searchParams.get("reviewed")).toBe("false"));
  fireEvent.change(screen.getByLabelText("Call review"), { target: { value: "" } });
  await waitFor(() => expect(callRequests().at(-1)!.searchParams.has("reviewed")).toBe(false));

  fireEvent.change(screen.getByLabelText("Call time window"), { target: { value: "7d" } });
  await waitFor(() =>
    expect(Date.now() - Date.parse(callRequests().at(-1)!.searchParams.get("from")!)).toBeGreaterThan(600_000_000),
  );
});

it("follows the window of the address, going back and forth included, and reads 24 hours for one it does not know", async () => {
  const router = show("ai", "?window=foo");
  await screen.findByText("chat first");
  expect(screen.getByLabelText<HTMLSelectElement>("Call time window").value).toBe("24h");
  const age = (index: number) => Date.now() - Date.parse(callRequests()[index]!.searchParams.get("from")!);
  expect(age(0)).toBeLessThan(87_000_000);
  await router.navigate("/projects/p/apps/a1/traces?window=7d");
  await waitFor(() => expect(callRequests().length).toBeGreaterThan(1));
  expect(age(callRequests().length - 1)).toBeGreaterThan(600_000_000);
  await router.navigate(-1);
  await waitFor(() => expect(age(callRequests().length - 1)).toBeLessThan(87_000_000));
});

it("leaves the Events tab to the events, whatever the platform", async () => {
  for (const platform of ["ai", "backend"]) {
    show(platform, "", "events");
    await screen.findByText("No matching events.");
    expect(screen.queryByRole("heading", { name: "Traces" })).toBeNull();
    cleanup();
  }
  expect(callRequests()).toHaveLength(0);
});
