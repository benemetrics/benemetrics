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
const requested: string[] = [];
let batch: object | null = null;
globalThis.fetch = (async (path: string) => {
  requested.push(path);
  if (/\/issues\/i1$/.test(path)) return Response.json({ ...record, latestEventId: null });
  if (/\/issues\/i1\/histogram/.test(path))
    return Response.json({
      data: Array.from({ length: 24 }, (_, index) => ({ bucket: String(index), count: index })),
    });
  if (/\/issues\/i1\/events/.test(path))
    return Response.json({
      data: [
        {
          eventId: "e1",
          messageId: "m1",
          receivedAt: new Date().toISOString(),
          title: "TypeError: boom",
          level: "error",
          release: "2.4.1",
          environment: "production",
          user: "ada",
          replayId: "rp1",
        },
      ],
    });
  if (path.includes("/issues/live"))
    return new Response(
      new ReadableStream({
        start: (controller) =>
          controller.enqueue(
            new TextEncoder().encode(`{}\n${batch ? JSON.stringify(batch) + "\n" : ""}`),
          ),
      }),
    );
  if (path.includes("/issues/counts"))
    return Response.json({ unresolved: 1, resolved: 0, ignored: 3 });
  return Response.json({ data: [record], meta: { nextCursor: null } });
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  batch = null;
});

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

it("opens the replay an occurrence carries from the issue details", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: /TypeError/ }));
  fireEvent.click((await screen.findAllByRole("button", { name: /Watch replay/ }))[0]!);
  expect(await screen.findByRole("dialog", { name: "Session replay" })).toBeTruthy();
  expect(screen.queryByText("No replay is available for this event.")).toBeNull();
  expect(requested.some((path) => path.includes("/replays/rp1"))).toBe(true);
});

it("charts how often the issue happened over the last 24 hours", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: /TypeError/ }));
  const [chart] = await screen.findAllByRole("img", { name: "Events in the last 24 hours" });
  expect(chart!.querySelectorAll("rect")).toHaveLength(24);
});

it("sorts by most frequent unless told otherwise", async () => {
  show();
  await screen.findByText("boom");
  expect(requested.some((path) => path.includes("sort=frequent"))).toBe(true);
});

it("leaves the rows it loaded unanimated", async () => {
  show();
  await screen.findByText("boom");
  expect(document.querySelector(".live-row")).toBeNull();
});

it("animates the issues a live batch adds or updates, and only those", async () => {
  batch = {
    receivedAt: new Date().toISOString(),
    newIssues: [{ id: "i2", fingerprint: "fp2", title: "RangeError: fresh" }],
    regressions: [],
    digests: [
      {
        eventId: "e8",
        fingerprint: "fp2",
        title: "RangeError: fresh",
        culprit: null,
        level: "error",
        type: "error",
        release: null,
        environment: null,
        user: null,
        tags: {},
      },
    ],
  };
  show();
  expect((await screen.findByText("fresh")).closest(".live-row")).not.toBeNull();
  expect(screen.getByText("boom").closest(".live-row")).toBeNull();
});
