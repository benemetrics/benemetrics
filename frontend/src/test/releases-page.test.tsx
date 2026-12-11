import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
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
globalThis.fetch = (async () =>
  Response.json([
    { ...release, ...sessions },
    {
      ...release,
      version: "0.9.0",
      firstSeen: tenDaysAgo,
      lastSeen: tenDaysAgo,
      ...sessions,
    },
  ])) as unknown as typeof fetch;

afterEach(cleanup);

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
  expect(screen.getByText(/90% crash-free/)).toBeTruthy();
  sessions = { sessionCount: 0, crashedSessionCount: 0 };
});

it("hides a release's crash-free rate when it has no sessions", async () => {
  show();
  await screen.findByText("0.9.0");
  expect(screen.queryByText(/crash-free/)).toBeNull();
});

it("names the browser tab after the app and page", async () => {
  show();
  await screen.findByText("0.9.0");
  expect(document.title).toBe("Checkout · Releases — benemetrics");
});
