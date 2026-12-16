import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { setSessionTokens } = await import("../lib/api");
const { default: IntegrationsPage } = await import("../routes/settings.integrations");

const id = "2f1c7d1e-0000-7000-8000-000000000001";
const row = {
  id,
  name: "Linear",
  type: "linear",
  updatedAt: "2026-12-16T10:00:00.000Z",
  secretsConfigured: ["api_key"],
};
let rows: unknown[] = [];
let refuse: Response | undefined;
const calls: { request: string; body: unknown }[] = [];
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  calls.push({ request: `${method} ${path}`, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (method === "GET") return Response.json(rows);
  if (refuse) return refuse;
  if (method === "DELETE") rows = [];
  else rows = [row];
  return Response.json(method === "DELETE" ? null : row);
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  calls.length = 0;
  rows = [];
  refuse = undefined;
});

function show() {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: ["admin"] }))}.s` });
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: "/", element: <IntegrationsPage /> }], {
        initialEntries: ["/"],
      })}
    />,
  );
}

it("shows a connect form when Linear is not connected", async () => {
  show();
  expect(await screen.findByLabelText("API key")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
});

it("connects with the entered key and does not show it afterwards", async () => {
  show();
  const field = (await screen.findByLabelText("API key")) as HTMLInputElement;
  expect(field.type).toBe("password");
  fireEvent.change(field, { target: { value: "lin_api_x" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));

  expect(await screen.findByText("Connected")).toBeTruthy();
  expect(calls.find((call) => call.request.startsWith("POST"))).toEqual({
    request: "POST /api/settings/connections",
    body: { name: "Linear", type: "linear", apiKey: "lin_api_x" },
  });
  expect(document.body.textContent).not.toContain("lin_api_x");
  expect((screen.getByLabelText("New API key") as HTMLInputElement).value).toBe("");
});

it("shows connected and never the key", async () => {
  rows = [row];
  show();
  expect(await screen.findByText("Connected")).toBeTruthy();
  expect(screen.queryByLabelText("API key")).toBeNull();
  expect(document.body.textContent).not.toContain("lin_api_");
});

it("replaces the key", async () => {
  rows = [row];
  show();
  fireEvent.change(await screen.findByLabelText("New API key"), { target: { value: "lin_api_new" } });
  fireEvent.click(screen.getByRole("button", { name: "Replace key" }));

  await waitFor(() =>
    expect(calls.find((call) => call.request.startsWith("PATCH"))).toEqual({
      request: `PATCH /api/settings/connections/${id}`,
      body: { apiKey: "lin_api_new" },
    }),
  );
  expect((screen.getByLabelText("New API key") as HTMLInputElement).value).toBe("");
});

it("removes the connection after confirming", async () => {
  rows = [row];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Remove connection" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

  await waitFor(() =>
    expect(calls.map((call) => call.request)).toContain(`DELETE /api/settings/connections/${id}`),
  );
  expect(await screen.findByLabelText("API key")).toBeTruthy();
});

it("shows the server's error when connecting fails", async () => {
  refuse = Response.json({ error: "A Linear connection already exists" }, { status: 409 });
  show();
  fireEvent.change(await screen.findByLabelText("API key"), { target: { value: "k" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));

  expect((await screen.findByRole("alert")).textContent).toContain("A Linear connection already exists");
});
