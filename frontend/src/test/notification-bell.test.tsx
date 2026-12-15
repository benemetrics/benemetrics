import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { setSessionTokens } = await import("../lib/api");
const { NotificationBell } = await import("../components/notifications");

const delivery = {
  seq: 3,
  notification: null,
  channel: null,
  attempts: 5,
  error: "boom",
  failedAt: "2026-12-15T10:00:00.000Z",
};
const event = {
  seq: 7,
  subject: "benemetrics.events.p.a",
  attempts: 100,
  error: "max deliveries exceeded",
  preview: "{",
  failedAt: "2026-12-15T10:00:00.000Z",
};
let deliveries: unknown[] = [];
let events: unknown[] = [];
globalThis.fetch = (async (path: string) =>
  Response.json(path.includes("/api/dead-events") ? events : deliveries)) as typeof fetch;
afterEach(cleanup);

const show = () => {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: ["admin"] }))}.s` });
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: "/", element: <NotificationBell /> }])}
    />,
  );
};

it("counts the dead-lettered events with the undelivered alerts", async () => {
  deliveries = [delivery];
  events = [event, { ...event, seq: 8 }];
  show();
  expect(await screen.findByLabelText("Notifications, 3 undelivered")).toBeTruthy();
});
