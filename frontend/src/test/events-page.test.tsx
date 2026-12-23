import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const {
  createMemoryRouter, Outlet, RouterProvider, useSearchParams,
  useParams,
} = await import(
  "react-router-dom"
);
const { default: EventsPage } = await import("@/routes/projects.$projectId.apps.$appId.events");
const { default: EventDetailPage } = await import(
  "@/routes/projects.$projectId.apps.$appId.events.$eventId"
);
const { setSessionTokens } = await import("@/lib/api");

const record = {
  id: "e1",
  receivedAt: new Date().toISOString(),
  envelopeItems: JSON.stringify([
    {
      header: { type: "event" },
      payload: {
        level: "error",
        release: "2.4.1",
        environment: "production",
        user: { email: "ada@example.com" },
        exception: {
          values: [
            {
              type: "TypeError",
              value: "boom",
              stacktrace: {
                frames: [
                  { filename: "node_modules/lib.js", function: "libCall", lineno: 3, colno: 1, in_app: false },
                  { filename: "src/cart.ts", function: "addItem", lineno: 12, colno: 5, in_app: true },
                ],
              },
            },
          ],
        },
      },
    },
  ]),
};
const replayRecord = {
  id: "r1",
  receivedAt: new Date().toISOString(),
  envelopeItems: JSON.stringify([
    {
      header: { type: "replay_event" },
      payload: { replay_id: "rp1", segment_id: 3, timestamp: 1_760_000_000, release: "2.4.1" },
    },
    { header: { type: "replay_recording" }, payload: {} },
  ]),
};
let owner: string | null = null;
const liveEvent = {
  id: "e2",
  receivedAt: new Date().toISOString(),
  envelopeItems: JSON.stringify([
    { header: { type: "event" }, payload: { level: "error", message: "live one" } },
  ]),
};
globalThis.fetch = (async (path: string) => {
  if (path.includes("/events/live"))
    return new Response(
      new ReadableStream({
        start: (controller) =>
          controller.enqueue(
            new TextEncoder().encode(`{"receivedAt":"${record.receivedAt}"}\n${JSON.stringify(replayRecord)}\n${JSON.stringify(liveEvent)}\n`),
          ),
      }),
    );
  if (path.includes("/events/e1/issue"))
    return owner ? Response.json({ id: owner }) : new Response(null, { status: 404 });
  if (path.includes("/events/e1") || path.includes("/events/r1"))
    return new Promise<Response>(() => {});
  return Response.json({ data: [record] });
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  owner = null;
});

function IssueProbe() {
  const [search] = useSearchParams();
  return <p>{`issue ${useParams()["issueId"]} event ${search.get("event")}`}</p>;
}

function show() {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId/apps/:appId",
        element: <Outlet context={{ app: { name: "Checkout" }, canWrite: true }} />,
        children: [
          { path: "events", element: <EventsPage /> },
          { path: "events/:eventId", element: <EventDetailPage /> },
          { path: "issues/:issueId", element: <IssueProbe /> },
        ],
      },
    ],
    { initialEntries: ["/projects/p/apps/a1/events"] },
  );
  render(<RouterProvider router={router} />);
}

it("opens an event from its row with what the list already holds, while its own request runs", async () => {
  show();
  fireEvent.click(await screen.findByRole("link", { name: /TypeError: boom/ }));
  expect(await screen.findByRole("heading", { name: "TypeError" })).toBeTruthy();
  expect(screen.queryByText("Loading event…")).toBeNull();
});

it("does not mark the list as live", async () => {
  show();
  await screen.findByText("TypeError: boom");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText("live")).toBeNull();
});

it("filters by level with the same segmented tabs as issues", async () => {
  show();
  await screen.findByText("TypeError: boom");
  expect(screen.getByRole("button", { name: "all" }).className).toContain("bg-card");
  fireEvent.click(screen.getByRole("button", { name: "warning" }));
  expect(screen.getByRole("button", { name: "warning" }).className).toContain("bg-card");
  expect(screen.getByRole("button", { name: "all" }).className).not.toContain("bg-card");
});

it("shows an event like an issue: type, stack trace with an App only toggle, tags and the raw event", async () => {
  show();
  fireEvent.click(await screen.findByRole("link", { name: /TypeError: boom/ }));
  await screen.findByRole("heading", { name: "TypeError" });
  expect(screen.getByRole("heading", { name: "Stack trace" })).toBeTruthy();
  expect(screen.getByText("addItem")).toBeTruthy();
  expect(screen.queryByText("libCall")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Full" }));
  expect(screen.getByText("libCall")).toBeTruthy();
  expect(screen.getByText(/environment:/).textContent).toContain("production");
  expect(screen.getByText(/user:/).textContent).toContain("ada@example.com");
  expect(screen.getByText("Raw event")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Watch replay/ })).toBeNull();
});

it("adds live events to the list but not replay segments", async () => {
  show();
  expect(await screen.findByText("live one")).toBeTruthy();
  expect(screen.queryByText(/Session replay/)).toBeNull();
  expect(screen.queryByText("Event")).toBeNull();
});

it("animates the live events and not the loaded ones", async () => {
  show();
  expect((await screen.findByText("live one")).closest(".live-row")).not.toBeNull();
  expect(document.querySelectorAll(".live-row").length).toBe(1);
});

it("opens the issue an event belongs to, with that event selected", async () => {
  owner = "i1";
  show();
  fireEvent.click(await screen.findByRole("link", { name: /TypeError: boom/ }));
  expect(await screen.findByText("issue i1 event e1")).toBeTruthy();
});
