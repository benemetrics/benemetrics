import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: ReleasesPage } = await import("@/routes/projects.$projectId.apps.$appId.releases");
const { setSessionTokens } = await import("@/lib/api");

const requested: URL[] = [];
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const usage = (key: string, calls: number, costUsd: number | null, errors: number, lastSeen = hoursAgo(3)) => ({
  key, firstSeen: hoursAgo(70), lastSeen, calls, inputTokens: calls * 100, outputTokens: calls * 20, cachedTokens: 0, reasoningTokens: 0,
  costUsd, errors, p50: 800, p95: 2500,
});
globalThis.fetch = (async (input: Request | string) => {
  const url = new URL(typeof input === "string" ? input : input.url, "http://localhost");
  requested.push(url);
  if (url.pathname.endsWith("/scores/usage"))
    return Response.json({
      data: [
        { key: "2.0.0", name: "quality", mean: 4.25, scores: 8 },
        { key: "1.0.0", name: "quality", mean: 3.1, scores: 5 },
      ],
    });
  if (url.pathname.endsWith("/llm/usage"))
    return Response.json({ data: [usage("2.0.0", 40, 0.8, 4), usage("1.0.0", 10, 0.5, 0, hoursAgo(50)), usage("", 2, null, 0)] });
  return new Response("", { status: 500 });
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  requested.length = 0;
});

function show() {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  render(
    <RouterProvider
      router={createMemoryRouter(
        [
          {
            path: "/projects/:projectId/apps/:appId",
            element: <Outlet context={{ app: { id: "a1", name: "agent", platform: "ai" }, crashFree: null }} />,
            children: [{ path: "releases", element: <ReleasesPage /> }],
          },
        ],
        { initialEntries: ["/projects/p/apps/a1/releases"] },
      )}
    />,
  );
}

it("compares an ai app's releases by their calls: cost, cost per call, errors, latency and scores, and asks for no sessions or events", async () => {
  show();
  const row = (await screen.findByText("2.0.0")).closest("tr")!;
  expect(row.textContent).toContain("40");
  expect(row.textContent).toContain("$0.80");
  expect(row.textContent).toContain("$0.02");
  expect(row.textContent).toContain("10%");
  expect(row.textContent).toContain("2.5 s");
  expect(row.textContent).toContain("quality 4.25 (8)");
  expect(row.textContent).toContain("3 hours ago");
  expect(screen.getByText("1.0.0").closest("tr")!.textContent).toContain("2 days ago");
  expect(screen.getByText("1.0.0").closest("tr")!.textContent).toContain("quality 3.10 (5)");
  expect(screen.getAllByText("—")[0]!.closest("tr")!.textContent).toContain("2");
  expect(requested.map(({ pathname }) => pathname.split("/").slice(-2).join("/")).sort()).toEqual([
    "llm/usage",
    "scores/usage",
  ]);
  expect(requested.every((url) => url.searchParams.get("groupBy") === "release")).toBe(true);
  expect(screen.queryByText("Crash-free")).toBeNull();
});

it("reads another window when asked", async () => {
  show();
  await screen.findByText("2.0.0");
  const first = Date.parse(requested[0]!.searchParams.get("from")!);
  requested.length = 0;
  fireEvent.change(screen.getByLabelText("Time window"), { target: { value: "30d" } });
  await waitFor(() => expect(requested.length).toBe(2));
  expect(Date.parse(requested[0]!.searchParams.get("from")!)).toBeLessThan(first - 20 * 86_400_000);
});
