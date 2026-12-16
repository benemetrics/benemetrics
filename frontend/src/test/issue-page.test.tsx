import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: IssuePage } = await import("@/routes/projects.$projectId.apps.$appId.issues.$issueId");
const { setSessionTokens } = await import("@/lib/api");

const issue = {
  id: "i1",
  appId: "a1",
  fingerprint: "TypeError@src/cart.ts:add",
  title: "TypeError: boom",
  culprit: "src/cart.ts:12",
  level: "error",
  type: "error",
  firstRelease: "2.4.0",
  lastRelease: "2.4.1",
  tags: "{}",
  status: "unresolved",
  resolvedAt: null,
  eventCount: 4,
  userCount: 2,
  firstSeen: new Date().toISOString(),
  lastSeen: new Date().toISOString(),
  latestEventId: null,
};
const occurrence = (eventId: string, user: string) => ({
  eventId,
  messageId: `m-${eventId}`,
  receivedAt: new Date().toISOString(),
  title: "TypeError: boom",
  level: "error",
  release: "2.4.1",
  environment: "production",
  user,
  replayId: "",
});
const older = {
  id: "e9",
  receivedAt: new Date().toISOString(),
  envelopeItems: JSON.stringify([
    {
      header: { type: "event" },
      payload: {
        level: "error",
        release: "2.4.0",
        environment: "staging",
        user: { email: "grace@example.com" },
        exception: {
          values: [
            {
              type: "TypeError",
              value: "boom",
              stacktrace: {
                frames: [{ filename: "src/older.ts", function: "olderCall", lineno: 3, colno: 1, in_app: true }],
              },
            },
          ],
        },
      },
    },
  ]),
};
globalThis.fetch = (async (path: string) => {
  if (/\/events\/e9$/.test(path)) return Response.json(older);
  if (/\/issues\/i1\/histogram/.test(path))
    return Response.json({ data: Array.from({ length: 24 }, () => ({ bucket: "", count: 1 })) });
  if (/\/issues\/i1\/events/.test(path)) return Response.json({ data: [occurrence("e1", "ada")] });
  return Response.json(issue);
}) as unknown as typeof fetch;

afterEach(cleanup);

function show(search: string, canWrite = true) {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId/apps/:appId",
        element: <Outlet context={{ app: { name: "Checkout" }, canWrite }} />,
        children: [{ path: "issues/:issueId", element: <IssuePage /> }],
      },
    ],
    { initialEntries: [`/projects/p/apps/a1/issues/i1${search}`] },
  );
  render(<RouterProvider router={router} />);
}

it("selects the latest event when no event is asked for", async () => {
  show("");
  expect((await screen.findByText(/^user:/)).textContent).toContain("ada");
});

it("selects the event it is opened from, even when it is not among the recent ones", async () => {
  show("?event=e9");
  expect((await screen.findByText(/^user:/)).textContent).toContain("grace@example.com");
  expect(screen.getByText("olderCall")).toBeTruthy();
  expect(screen.getByText("event e9")).toBeTruthy();
});

it("links to a prefilled Linear form", async () => {
  show("");
  const link = await screen.findByRole("link", { name: "Create in Linear" });
  const href = link.getAttribute("href") ?? "";
  expect(href.startsWith("https://linear.new?")).toBe(true);
  expect(new URL(href).searchParams.get("description")).toContain(
    "http://localhost/projects/p/apps/a1/issues/i1",
  );
  expect(link.getAttribute("target")).toBe("_blank");
});

it("does not give the Linear page access to the opener", async () => {
  show("");
  const link = await screen.findByRole("link", { name: "Create in Linear" });
  expect(link.getAttribute("rel")).toContain("noopener");
});

it("shows the Linear link to people who cannot write", async () => {
  show("", false);
  expect(await screen.findByRole("link", { name: "Create in Linear" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /resolve/i })).toBeNull();
});
