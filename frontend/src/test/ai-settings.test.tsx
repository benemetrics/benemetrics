import { afterEach, expect, it, spyOn } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: AiSettingsPage } = await import("@/routes/projects.$projectId.apps.$appId.ai");

const { setSessionTokens, clearSession } = await import("@/lib/api");

afterEach(() => {
  cleanup();
  clearSession();
});

function mount(canWrite: boolean) {
  const router = createMemoryRouter([{
    path: "/apps/:appId",
    element: <Outlet context={{ canWrite, app: { id: "app", name: "App" } }} />,
    children: [{ path: "ai", element: <AiSettingsPage /> }],
  }], { initialEntries: ["/apps/app/ai"] });
  render(<RouterProvider router={router} />);
}

it("loads values, validates the rate, and saves both values together", async () => {
  const writes: unknown[] = [];
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, "fetch").mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).endsWith("/api/ai")) return Response.json({ model: "model" });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      return Response.json(body);
    }
    return Response.json({ dailyLimit: 5, autoMinRate: 1.5 });
  });
  setSessionTokens({ idToken: `header.${btoa(JSON.stringify({ groups: ["admin"] }))}.signature` });
  mount(true);
  const limit = await screen.findByLabelText<HTMLInputElement>("Suggestions per UTC day");
  const rate = screen.getByLabelText<HTMLInputElement>("Minimum events per minute");
  expect(limit.value).toBe("5");
  expect(rate.value).toBe("1.5");
  fireEvent.change(limit, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(writes).toEqual([]);
  fireEvent.change(limit, { target: { value: "10" } });
  fireEvent.change(rate, { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toEqual([{ dailyLimit: 10, autoMinRate: 2 }]));
  await screen.findByRole("button", { name: "Save" });
  fireEvent.change(limit, { target: { value: "" } });
  fireEvent.change(rate, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes.at(-1)).toEqual({ dailyLimit: null, autoMinRate: null }));
  fetch.mockRestore();
});

it("shows server configuration status and disables read-only inputs", async () => {
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, "fetch").mockImplementation(async (url: RequestInfo | URL) =>
    Response.json(String(url).endsWith("/api/ai") ? { model: null } : { dailyLimit: null, autoMinRate: null }),
  );
  mount(false);
  expect(await screen.findByText("AI is not configured on this server")).toBeTruthy();
  expect((await screen.findByLabelText("Suggestions per UTC day")).closest("fieldset")?.disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  fetch.mockRestore();
});
