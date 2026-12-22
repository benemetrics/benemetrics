import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: ReleasesPage } = await import("@/routes/projects.$projectId.apps.$appId.releases");
const { setSessionTokens } = await import("@/lib/api");

const requested: URL[] = [];
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const release = (version: string, lastSeen: string, eventCount: number) => ({
  version, firstSeen: hoursAgo(300), lastSeen, eventCount, issueCount: 2, newIssueCount: 1, regressedIssueCount: 0,
  unresolvedIssueCount: 2, userCount: 3, fatalCount: 0, environments: ["production"], replayCount: 0,
  sessionCount: 0, crashedSessionCount: 0, trend: [],
});
const usage = (key: string, calls: number, costUsd: number, errors: number) => ({
  key, firstSeen: hoursAgo(70), lastSeen: hoursAgo(3), calls, inputTokens: calls * 100, outputTokens: calls * 20,
  cachedTokens: 0, reasoningTokens: 0, costUsd, errors, p50: 800, p95: 2500,
});
globalThis.fetch = (async (input: Request | string) => {
  const url = new URL(typeof input === "string" ? input : input.url, "http://localhost");
  requested.push(url);
  if (url.pathname.endsWith("/releases/totals")) return Response.json({ active: 1, dead: 1, eventCount: 50 });
  if (url.pathname.endsWith("/releases"))
    return Response.json({ data: [release("2.0.0", hoursAgo(3), 40), release("1.0.0", hoursAgo(240), 10)], nextCursor: null });
  if (url.pathname.endsWith("/scores/usage"))
    return Response.json({
      data: [
        { key: "2.0.0", name: "quality", mean: 4.25, scores: 8 },
        { key: "1.0.0", name: "quality", mean: 3.1, scores: 5 },
      ],
    });
  if (url.pathname.endsWith("/llm/usage")) return Response.json({ data: [usage("2.0.0", 40, 0.8, 4), usage("1.0.0", 10, 0.5, 0)] });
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

const card = async (version: string) => {
  await screen.findByText("Active releases");
  return (await screen.findAllByText(version)).map((node) => node.closest("article")).find(Boolean)!;
};

it("shows an ai app's releases like any app's, active and dead, with the cost of their calls instead of crash-free", async () => {
  show();
  const active = await card("2.0.0");
  expect(active.textContent).toContain("2issues");
  expect(active.textContent).toContain("affected users");
  expect(screen.getByText("Active releases")).toBeTruthy();
  expect(screen.getByText("Dead releases")).toBeTruthy();
  expect(screen.getByText("Cost").parentElement!.textContent).toContain("$1.30");
  expect(screen.queryByText("Crash-free")).toBeNull();
  expect(screen.queryByText("replays")).toBeNull();
  expect(screen.queryByLabelText("Time window")).toBeNull();
});

it("adds the calls of each release: calls, cost, cost per call, tokens, errors, latency and scores", async () => {
  show();
  const active = await card("2.0.0");
  await screen.findAllByText(/quality 4\.25 \(8\)/);
  for (const text of ["40", "$0.80", "$0.02", "10%", "2.5 s", "quality 4.25 (8)"]) expect(active.textContent).toContain(text);
  const dead = await card("1.0.0");
  for (const text of ["$0.50", "quality 3.10 (5)"]) expect(dead.textContent).toContain(text);
  expect(dead.textContent).not.toContain("replays");
  expect(requested.filter((url) => url.pathname.endsWith("/usage")).every((url) => url.searchParams.get("groupBy") === "release")).toBe(true);
});
