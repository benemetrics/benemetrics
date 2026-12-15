import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { setSessionTokens } = await import("../lib/api");
const { default: NotificationsPage } = await import("../routes/notifications");

const unparsable = {
  seq: 4,
  notification: null,
  channel: null,
  attempts: 5,
  preview: '{"channel":{"id":"c"',
  error: "unparsable delivery",
  failedAt: "2026-12-15T10:00:00.000Z",
};
globalThis.fetch = (async (_input: string) => Response.json([unparsable])) as typeof fetch;
afterEach(cleanup);

it("shows the raw message of a delivery that could not be parsed, with no resend", async () => {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: ["admin"] }))}.s` });
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: "/", element: <NotificationsPage /> }])}
    />,
  );
  expect(await screen.findByText(unparsable.preview)).toBeTruthy();
  expect(screen.getByText("unparsable delivery")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Resend/ })).toBeNull();
  expect(screen.getByRole("button", { name: /Dismiss/ })).toBeTruthy();
});
