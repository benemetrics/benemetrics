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
const jiraRow = {
  id,
  name: "Jira",
  type: "jira",
  updatedAt: "2026-12-16T10:00:00.000Z",
  secretsConfigured: ["api_token"],
  siteUrl: "https://acme.atlassian.net",
  email: "ops@acme.com",
  projectKey: "OPS",
};
let rows: unknown[] = [];
let refuse: Response | undefined;
let refuseDelete: Response | undefined;
let refuseProjects: Response | undefined;
const calls: { request: string; body: unknown }[] = [];
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  calls.push({ request: `${method} ${path}`, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (/\/jira\/projects$/.test(path))
    return refuseProjects ?? Response.json([{ id: "10000", key: "OPS", name: "Ops" }]);
  if (/\/jira\/issue-types$/.test(path)) return Response.json([{ id: "10001", name: "Bug" }]);
  if (method === "GET") return Response.json(rows);
  if (method === "DELETE") {
    if (refuseDelete) return refuseDelete;
    rows = [];
    return Response.json(null);
  }
  if (refuse) return refuse;
  if (method === "PUT") return Response.json(jiraRow);
  const created = (JSON.parse(String(init?.body)) as { type?: string }).type === "jira" ? jiraRow : row;
  rows = [created];
  return Response.json(created);
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  calls.length = 0;
  rows = [];
  refuse = undefined;
  refuseDelete = undefined;
  refuseProjects = undefined;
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

const fillJira = async () => {
  fireEvent.click(await screen.findByRole("tab", { name: /^Jira/ }));
  fireEvent.change(await screen.findByLabelText("Site"), { target: { value: " Acme.atlassian.net/ " } });
  fireEvent.change(screen.getByLabelText("Account email"), { target: { value: "ops@acme.com" } });
  fireEvent.change(screen.getByLabelText("API token"), { target: { value: "jira-token" } });
  fireEvent.click(screen.getByRole("button", { name: "Load projects" }));
  fireEvent.change(await screen.findByLabelText("Project"), { target: { value: "10000" } });
  fireEvent.change(await screen.findByLabelText("Issue type"), { target: { value: "10001" } });
};

it("offers Linear and Jira, and marks the connected one", async () => {
  rows = [row];
  show();
  expect(await screen.findByRole("tab", { name: "Linear (connected)" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Jira" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Linear (connected)" }).getAttribute("aria-selected")).toBe("true");
});

it("opens on the Jira tab with the saved site and account, and never the token", async () => {
  rows = [jiraRow];
  show();
  expect(await screen.findByText("OPS")).toBeTruthy();
  expect((screen.getByLabelText("Site") as HTMLInputElement).value).toBe("https://acme.atlassian.net");
  expect((screen.getByLabelText("Account email") as HTMLInputElement).value).toBe("ops@acme.com");
  expect((screen.getByLabelText("New API token") as HTMLInputElement).value).toBe("");
  expect(screen.getByRole("button", { name: "Remove connection" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
  expect(document.body.textContent).not.toContain("jira-token");
});

it("edits the Jira connection in place: new token, project and issue type", async () => {
  rows = [jiraRow];
  show();
  fireEvent.change(await screen.findByLabelText("Account email"), { target: { value: "dev@acme.com" } });
  fireEvent.change(screen.getByLabelText("New API token"), { target: { value: "second-token" } });
  fireEvent.click(screen.getByRole("button", { name: "Load projects" }));
  fireEvent.change(await screen.findByLabelText("Project"), { target: { value: "10000" } });
  fireEvent.change(await screen.findByLabelText("Issue type"), { target: { value: "10001" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() => expect(calls.some((call) => call.request === `PUT /api/settings/connections/${id}/jira`)).toBe(true));
  expect(calls.find((call) => call.request.startsWith("PUT"))?.body).toEqual({
    siteUrl: "https://acme.atlassian.net",
    email: "dev@acme.com",
    apiToken: "second-token",
    projectId: "10000",
    projectKey: "OPS",
    issueTypeId: "10001",
  });
  expect(calls.some((call) => call.request.startsWith("DELETE") || call.request === "POST /api/settings/connections")).toBe(false);
  await waitFor(() => expect((screen.getByLabelText("New API token") as HTMLInputElement).value).toBe(""));
  expect(document.body.textContent).not.toContain("second-token");
});

it("keeps the form and shows the message when Jira refuses the changes", async () => {
  rows = [jiraRow];
  refuse = Response.json({ error: "Jira did not accept the site, email and token" }, { status: 400 });
  show();
  fireEvent.change(await screen.findByLabelText("New API token"), { target: { value: "bad" } });
  fireEvent.click(screen.getByRole("button", { name: "Load projects" }));
  fireEvent.change(await screen.findByLabelText("Project"), { target: { value: "10000" } });
  fireEvent.change(await screen.findByLabelText("Issue type"), { target: { value: "10001" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Jira did not accept");
  expect(screen.getByRole("button", { name: "Remove connection" })).toBeTruthy();
});

it("loads the projects and issue types of the site, then connects Jira", async () => {
  show();
  await fillJira();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));

  await waitFor(() => expect(calls.find((call) => call.request === "POST /api/settings/connections")).toBeTruthy());
  expect(calls.find((call) => call.request.endsWith("/jira/projects"))?.body).toEqual({
    siteUrl: "https://acme.atlassian.net",
    email: "ops@acme.com",
    apiToken: "jira-token",
  });
  expect(calls.find((call) => call.request.endsWith("/jira/issue-types"))?.body).toEqual({
    siteUrl: "https://acme.atlassian.net",
    email: "ops@acme.com",
    apiToken: "jira-token",
    projectId: "10000",
  });
  expect(calls.find((call) => call.request === "POST /api/settings/connections")?.body).toEqual({
    name: "Jira",
    type: "jira",
    siteUrl: "https://acme.atlassian.net",
    email: "ops@acme.com",
    apiToken: "jira-token",
    projectId: "10000",
    projectKey: "OPS",
    issueTypeId: "10001",
  });
  expect(document.body.textContent).not.toContain("jira-token");
});

it("shows the server's message when Jira refuses the site, email or token", async () => {
  refuseProjects = Response.json({ error: "Jira did not accept the site, email and token" }, { status: 400 });
  show();
  fireEvent.click(await screen.findByRole("tab", { name: /^Jira/ }));
  fireEvent.change(await screen.findByLabelText("Site"), { target: { value: "acme.atlassian.net" } });
  fireEvent.change(screen.getByLabelText("Account email"), { target: { value: "ops@acme.com" } });
  fireEvent.change(screen.getByLabelText("API token"), { target: { value: "bad" } });
  fireEvent.click(screen.getByRole("button", { name: "Load projects" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Jira did not accept");
  expect(screen.queryByLabelText("Project")).toBeNull();
});

it("asks before replacing the connected tracker, then removes it and connects the other", async () => {
  rows = [row];
  show();
  await fillJira();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  expect(calls.some((call) => call.request === "POST /api/settings/connections")).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "Replace" }));

  await waitFor(() => expect(calls.some((call) => call.request === "POST /api/settings/connections")).toBe(true));
  const writes = calls.map((call) => call.request).filter((request) => !request.startsWith("GET") && !request.includes("/jira/"));
  expect(writes).toEqual([`DELETE /api/settings/connections/${id}`, "POST /api/settings/connections"]);
});

it("keeps the connected tracker when removing it fails", async () => {
  rows = [row];
  refuseDelete = Response.json({ error: "boom" }, { status: 500 });
  show();
  await fillJira();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  fireEvent.click(await screen.findByRole("button", { name: "Replace" }));

  expect((await screen.findByRole("alert")).textContent).toContain("boom");
  expect(calls.some((call) => call.request === "POST /api/settings/connections")).toBe(false);
});

it("replaces Jira with Linear after asking", async () => {
  rows = [jiraRow];
  show();
  fireEvent.click(await screen.findByRole("tab", { name: "Linear" }));
  fireEvent.change(await screen.findByLabelText("API key"), { target: { value: "lin_api_x" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  fireEvent.click(await screen.findByRole("button", { name: "Replace" }));

  await waitFor(() => expect(calls.some((call) => call.request === "POST /api/settings/connections")).toBe(true));
  expect(calls.map((call) => call.request).filter((request) => request.startsWith("DELETE"))).toEqual([
    `DELETE /api/settings/connections/${id}`,
  ]);
});

it("shows the real state when the new tracker is refused after the old one was removed", async () => {
  rows = [row];
  refuse = Response.json({ error: "Jira did not accept the site, email and token" }, { status: 400 });
  show();
  await fillJira();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  fireEvent.click(await screen.findByRole("button", { name: "Replace" }));

  await waitFor(() => expect(screen.getByRole("tab", { name: "Linear" })).toBeTruthy());
  expect(screen.queryByRole("tab", { name: "Linear (connected)" })).toBeNull();
  expect((await screen.findByRole("alert")).textContent).toContain("Jira did not accept");
});
