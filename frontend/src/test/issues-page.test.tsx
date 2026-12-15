import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: IssuesPage } = await import("@/routes/projects.$projectId.apps.$appId.index");
const { setSessionTokens } = await import("@/lib/api");

const record = {
  id: "i1",
  appId: "a1",
  fingerprint: "TypeError@src/cart.ts:add",
  title: "TypeError: boom",
  culprit: "src/cart.ts:12",
  level: "error",
  type: "error",
  firstRelease: "2.4.0",
  lastRelease: "2.4.1",
  tags: JSON.stringify({ browser: "Chrome 131", os: "Windows 11" }),
  status: "unresolved",
  resolvedAt: null,
  eventCount: 4,
  userCount: 2,
  firstSeen: new Date().toISOString(),
  lastSeen: new Date().toISOString(),
  latestEventId: "e1",
};
globalThis.fetch = (async (path: string) => {
  if (path.includes("/issues/live"))
    return new Response(
      new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode("{}\n")),
      }),
    );
  if (path.includes("/issues/counts"))
    return Response.json({ unresolved: 1, resolved: 0, ignored: 3 });
  return Response.json({ data: [record], meta: { nextCursor: null } });
}) as unknown as typeof fetch;

afterEach(cleanup);

function show(search = "") {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId/apps/:appId",
        element: <Outlet context={{ app: { name: "Checkout" }, canWrite: true }} />,
        children: [{ index: true, element: <IssuesPage /> }],
      },
    ],
    { initialEntries: [`/projects/p/apps/a1${search}`] },
  );
  render(<RouterProvider router={router} />);
}

it("keeps suggesting values after a filter key is accepted", async () => {
  show();
  await screen.findByText("TypeError");
  fireEvent.change(screen.getByLabelText("Search issues"), { target: { value: "release:" } });
  expect(await screen.findByText("release:2.4.1")).toBeTruthy();
});

it("keeps the status tabs and selects All when opened from a release", async () => {
  show("?status=all&q=release%3A2.4.1");
  await screen.findByText("TypeError");
  for (const name of ["unresolved", "resolved", "ignored", "all"])
    expect(screen.getByRole("button", { name: new RegExp(`^${name}`) })).toBeTruthy();
  expect(screen.queryByText("all statuses")).toBeNull();
});

it("does not mark the list as live", async () => {
  show();
  await screen.findByText("TypeError");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText("live")).toBeNull();
});
