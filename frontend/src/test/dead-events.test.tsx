import { afterEach, expect, it } from "bun:test";
import type { ReactNode } from "react";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { setSessionTokens } = await import("../lib/api");
const { DeadEvents } = await import("../components/dead-events");
const { default: NotificationsPage } = await import("../routes/notifications");

const entry = {
  seq: 7,
  subject: "benemetrics.events.p.a",
  attempts: 100,
  error: "max deliveries exceeded",
  preview: '{"appId":"a","issueEvents":"[oops',
  failedAt: "2026-12-15T10:00:00.000Z",
};
let listed: unknown[] = [];
const calls: string[] = [];
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  calls.push(`${init?.method ?? "GET"} ${path}`);
  if (path.includes("/api/notifications/dlq")) return Response.json([]);
  return Response.json(init?.method === undefined || init.method === "GET" ? listed : null);
}) as typeof fetch;
afterEach(() => {
  cleanup();
  calls.length = 0;
});

const show = (page: ReactNode = <DeadEvents />) => {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: ["admin"] }))}.s` });
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: "/", element: page }], {
        initialEntries: ["/"],
      })}
    />,
  );
};

it("lists a dead-lettered event with its subject, attempts and error", async () => {
  listed = [entry];
  show();
  expect(await screen.findByText(entry.preview)).toBeTruthy();
  expect(screen.getByText(entry.subject)).toBeTruthy();
  expect(screen.getByText("attempts: 100")).toBeTruthy();
  expect(screen.getByText("max deliveries exceeded")).toBeTruthy();
});

it("resends an entry and dismisses another, then reloads the list", async () => {
  listed = [entry, { ...entry, seq: 6 }];
  show();
  const resend = await screen.findAllByRole("button", { name: /Resend/ });
  listed = [{ ...entry, seq: 6 }];
  fireEvent.click(resend[0]!);
  await waitFor(() => expect(calls).toContain("POST /api/dead-events/7/resend"));
  const dismiss = await screen.findByRole("button", { name: /Dismiss/ });
  listed = [];
  fireEvent.click(dismiss);
  await waitFor(() => expect(calls).toContain("DELETE /api/dead-events/6"));
  expect(await screen.findByText("No dead-lettered events.")).toBeTruthy();
});

it("groups the dead events under the Notifications page, next to the deliveries", async () => {
  listed = [entry];
  show(<NotificationsPage />);
  expect(await screen.findByText("No dead-lettered notifications.")).toBeTruthy();
  expect(calls.some((call) => call.includes("/api/dead-events"))).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Events" }));

  expect(await screen.findByText(entry.preview)).toBeTruthy();
  expect(screen.queryByText("No dead-lettered notifications.")).toBeNull();
});
