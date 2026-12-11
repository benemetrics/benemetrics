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
globalThis.fetch = (async () =>
  Response.json([
    {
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
      sessionCount: 0,
      crashedSessionCount: 0,
      trend: [],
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
            context={{ crashFree: { sessionCount: 8, crashedSessionCount: 2 } }}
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
