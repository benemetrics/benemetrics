import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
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
        exception: { values: [{ type: "TypeError", value: "boom" }] },
      },
    },
  ]),
};
globalThis.fetch = (async (path: string) => {
  if (path.includes("/events/live"))
    return new Response(
      new ReadableStream({
        start: (controller) =>
          controller.enqueue(new TextEncoder().encode(`{"receivedAt":"${record.receivedAt}"}\n`)),
      }),
    );
  if (path.includes("/events/e1")) return new Promise<Response>(() => {});
  return Response.json({ data: [record] });
}) as unknown as typeof fetch;

afterEach(cleanup);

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
  expect(await screen.findByRole("heading", { name: "TypeError: boom" })).toBeTruthy();
  expect(screen.queryByText("Loading event…")).toBeNull();
});

it("does not mark the list as live", async () => {
  show();
  await screen.findByText("TypeError: boom");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText("live")).toBeNull();
});
