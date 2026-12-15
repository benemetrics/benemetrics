import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: ReleasesPage } = await import(
  "@/routes/projects.$projectId.apps.$appId.releases"
);
const { setSessionTokens } = await import("@/lib/api");

const now = new Date().toISOString();
const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
const release = {
  version: "1.0.0",
  firstSeen: now,
  lastSeen: now,
  eventCount: 5,
  issueCount: 1,
  newIssueCount: 1,
  regressedIssueCount: 0,
  unresolvedIssueCount: 1,
  userCount: 3,
  fatalCount: 0,
  environments: ["production", "staging"],
  replayCount: 0,
  trend: [],
};
// Every listed release, one active and one dead, has these session counts.
let sessions = { sessionCount: 0, crashedSessionCount: 0 };
let failNextPage = false;
globalThis.fetch = (async (path: string) => {
  if (path.endsWith("/totals")) return Response.json({ active: 1, dead: 1, eventCount: 10 });
  if (path.includes("cursor=next") && failNextPage) {
    failNextPage = false;
    return Response.json({ error: "Try again" }, { status: 500 });
  }
  if (path.includes("cursor=next")) return Response.json({ data: [{ ...release, version: "0.9.0", firstSeen: tenDaysAgo, lastSeen: tenDaysAgo, ...sessions }], nextCursor: null });
  return Response.json({ data: [{ ...release, ...sessions }], nextCursor: "next" });
}) as unknown as typeof fetch;

afterEach(() => { cleanup(); failNextPage = false; });

// The page sits under the app layout, which provides the app's crash-free
// sessions.
function show() {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId/apps/:appId",
        element: (
          <Outlet
            context={{
              app: { name: "Checkout" },
              crashFree: { sessionCount: 8, crashedSessionCount: 2 },
            }}
          />
        ),
        children: [{ path: "releases", element: <ReleasesPage /> }],
      },
    ],
    { initialEntries: ["/projects/p/apps/a1/releases"] },
  );
  render(<RouterProvider router={router} />);
}

it("labels a release's user count as the users who hit an error", async () => {
  show();
  expect(await screen.findByText("affected users")).toBeTruthy();
});

it("shows the app's crash-free sessions from the layout", async () => {
  show();
  expect(await screen.findByText("75%")).toBeTruthy();
});

it("tags an active release with its environments", async () => {
  show();
  expect(await screen.findByText("production")).toBeTruthy();
  expect(screen.getByText("staging")).toBeTruthy();
});

it("shows each release's crash-free rate when it has sessions", async () => {
  sessions = { sessionCount: 10, crashedSessionCount: 1 };
  show();
  expect(await screen.findByText("90%")).toBeTruthy();
  expect(screen.getByText("crash-free")).toBeTruthy();
  fireEvent.click(screen.getByText("Load more releases"));
  expect(await screen.findByText(/90% crash-free/)).toBeTruthy();
  sessions = { sessionCount: 0, crashedSessionCount: 0 };
});

it("hides a release's crash-free rate when it has no sessions", async () => {
  show();
  fireEvent.click(await screen.findByText("Load more releases"));
  await screen.findByText("0.9.0");
  expect(screen.queryByText(/crash-free/)).toBeNull();
});

it("names the browser tab after the app and page", async () => {
  show();
  fireEvent.click(await screen.findByText("Load more releases"));
  await screen.findByText("0.9.0");
  expect(document.title).toBe("Checkout · Releases — benemetrics");
});

it("loads more releases on demand and keeps overall totals", async () => {
  show();
  expect(await screen.findByText("Load more releases")).toBeTruthy();
  expect(screen.queryByText("0.9.0")).toBeNull();
  fireEvent.click(screen.getByText("Load more releases"));
  expect(await screen.findByText("0.9.0")).toBeTruthy();
  expect(screen.queryByText("Load more releases")).toBeNull();
});

it("keeps loaded releases when a page fails and allows a retry", async () => {
  failNextPage = true;
  show();
  fireEvent.click(await screen.findByText("Load more releases"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getAllByText("1.0.0").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByText("Load more releases"));
  expect(await screen.findByText("0.9.0")).toBeTruthy();
});
