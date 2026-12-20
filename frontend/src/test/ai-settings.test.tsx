import { afterEach, expect, it, spyOn } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { default: IntegrationsPage } = await import("@/routes/settings.integrations");
const { default: SettingsLayout } = await import("@/routes/settings");
const { App } = await import("@/App");

const { setSessionTokens, clearSession } = await import("@/lib/api");

afterEach(() => {
  cleanup();
  clearSession();
  window.history.replaceState(null, "", "/");
});

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const appId = "0190f5a0-0000-7000-8000-00000000000a";
const otherId = "0190f5a0-0000-7000-8000-00000000000b";

function mount(search = "") {
  const router = createMemoryRouter([{
    path: "/settings",
    element: <SettingsLayout />,
    children: [{ path: "integrations", element: <IntegrationsPage /> }],
  }], { initialEntries: [`/settings/integrations${search}`] });
  render(<RouterProvider router={router} />);
}

function catalog(path: string, canWrite = true) {
  const project = { id: projectId, name: "Project" };
  if (path === "/api/projects") return [project];
  if (path === `/api/projects/${projectId}`) return { ...project, canWrite };
  if (path === `/api/projects/${projectId}/apps`) {
    return [{ id: appId, name: "First app" }, { id: otherId, name: "Second app" }];
  }
}

it("loads values, validates the rate, and saves both values together", async () => {
  const writes: unknown[] = [];
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, "fetch").mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/ai") return Response.json({ model: "model" });
    const listed = catalog(path);
    if (listed) return Response.json(listed);
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      writes.push({ path, body });
      return Response.json(body);
    }
    return Response.json({ dailyLimit: 5, autoMinRate: 1.5 });
  });
  setSessionTokens({ idToken: `header.${btoa(JSON.stringify({ groups: ["admin"] }))}.signature` });
  mount();
  expect(screen.getByRole("link", { name: "Integrations" }).getAttribute("href")).toBe(
    "/settings/integrations",
  );
  await screen.findByRole("option", { name: "Project" });
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/ai-settings"))).toBe(false);
  fireEvent.change(screen.getByLabelText("Project"), { target: { value: projectId } });
  await screen.findByRole("option", { name: "First app" });
  fireEvent.change(screen.getByLabelText("App"), { target: { value: appId } });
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
  await waitFor(() => expect(writes).toEqual([{
    path: `/api/apps/${appId}/ai-settings`, body: { dailyLimit: 10, autoMinRate: 2 },
  }]));
  await screen.findByRole("button", { name: "Save" });
  fireEvent.change(limit, { target: { value: "" } });
  fireEvent.change(rate, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes.at(-1)).toEqual({
    path: `/api/apps/${appId}/ai-settings`, body: { dailyLimit: null, autoMinRate: null },
  }));
  fetch.mockRestore();
});

it("shows server configuration status and disables read-only inputs", async () => {
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    const path = String(url).split("?")[0]!;
    return Response.json(path === "/api/ai" ? { model: null } : catalog(path, false) ??
      { dailyLimit: null, autoMinRate: null });
  });
  setSessionTokens({ idToken: `header.${btoa(JSON.stringify({ groups: ["admin"] }))}.signature` });
  mount(`?projectId=${projectId}&appId=${appId}`);
  expect(await screen.findByText("AI is not configured on this server")).toBeTruthy();
  expect((await screen.findByLabelText("Suggestions per UTC day")).closest("fieldset")?.disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  fetch.mockRestore();
});

it("switches apps without carrying unsaved AI settings to the next app", async () => {
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    const path = String(url).split("?")[0]!;
    return Response.json(path === "/api/ai" ? { model: "model" } : catalog(path) ??
      { dailyLimit: path.includes(appId) ? 5 : 12, autoMinRate: null });
  });
  setSessionTokens({ idToken: `header.${btoa(JSON.stringify({ groups: ["admin"] }))}.signature` });
  mount(`?projectId=${projectId}&appId=${appId}`);
  const limit = await screen.findByLabelText<HTMLInputElement>("Suggestions per UTC day");
  expect(limit.value).toBe("5");
  fireEvent.change(limit, { target: { value: "17" } });
  fireEvent.change(screen.getByLabelText("App"), { target: { value: otherId } });
  await waitFor(() => {
    expect(screen.getByLabelText<HTMLInputElement>("Suggestions per UTC day").value).toBe("12");
  });
  fetch.mockRestore();
});

it("redirects an old app AI link to Integrations and opens the linked app", async () => {
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/ai") return Response.json({ model: "model" });
    if (path === `/api/projects/${projectId}/apps`) return Response.json([]);
    if (path === `/api/apps/${appId}`) return Response.json({ id: appId, projectId, name: "Linked app" });
    if (path === `/api/apps/${appId}/ai-settings`) return Response.json({ dailyLimit: 9, autoMinRate: null });
    const data = catalog(path);
    return data ? Response.json(data) : new Response(null, { status: 404 });
  });
  window.history.replaceState(null, "", `/projects/${projectId}/apps/${appId}/ai`);
  render(<App />);
  expect((await screen.findByLabelText<HTMLInputElement>("Suggestions per UTC day")).value).toBe("9");
  expect(window.location.pathname).toBe("/settings/integrations");
  expect((screen.getByLabelText("App") as HTMLSelectElement).selectedOptions[0]?.text).toBe("Linked app");
  fetch.mockRestore();
});
