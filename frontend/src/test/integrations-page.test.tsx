import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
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
};
const alertId = "0190f5a0-0000-7000-8000-00000000000f";
const alertRow = {
  id: alertId,
  name: "Company SMTP",
  type: "email",
  config: { host: "smtp.acme.com", port: 587 },
  secretsConfigured: ["password"],
  updatedAt: "2026-12-17T10:00:00.000Z",
};
let alertRows: unknown[] = [];
let refuseAlertDelete: Response | undefined;
let rows: unknown[] = [];
let refuse: Response | undefined;
let refuseDelete: Response | undefined;
let refuseCheck: Response | undefined;
const calls: { request: string; body: unknown }[] = [];
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  calls.push({ request: `${method} ${path}`, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (path.includes("/alert-connections")) {
    if (method === "GET") return Response.json(alertRows);
    if (method === "DELETE") return refuseAlertDelete ?? Response.json(null);
    return Response.json(alertRow);
  }
  if (path === "/api/settings/ai") return Response.json({ baseUrl: "", model: "", keyConfigured: false });
  if (/\/(jira|linear)\/check$/.test(path)) return refuseCheck ?? Response.json(null);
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
  refuseCheck = undefined;
  alertRows = [];
  refuseAlertDelete = undefined;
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
};

it("gives the alert connections heading an icon like the issue tracker's", async () => {
  show();
  const issueTracker = (await screen.findByRole("heading", { name: "Issue tracker" })).parentElement!;
  const alerts = screen.getByRole("heading", { name: "Alert connections" }).parentElement!;
  expect(issueTracker.querySelector("svg")).toBeTruthy();
  expect(alerts.querySelector("svg")?.getAttribute("class")).toBe(
    issueTracker.querySelector("svg")?.getAttribute("class")?.replace("lucide-plug", "lucide-bell-ring"),
  );
});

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
  expect(await screen.findByText("ops@acme.com")).toBeTruthy();
  expect((screen.getByLabelText("Site") as HTMLInputElement).value).toBe("https://acme.atlassian.net");
  expect((screen.getByLabelText("Account email") as HTMLInputElement).value).toBe("ops@acme.com");
  expect((screen.getByLabelText("Site") as HTMLInputElement).readOnly).toBe(true);
  expect((screen.getByLabelText("New API token") as HTMLInputElement).value).toBe("");
  expect(screen.getByRole("button", { name: "Remove connection" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
  expect(document.body.textContent).not.toContain("jira-token");
});

it("edits the Jira connection in place with a new token", async () => {
  rows = [jiraRow];
  show();
  fireEvent.change(await screen.findByLabelText("Account email"), { target: { value: "dev@acme.com" } });
  fireEvent.change(screen.getByLabelText("New API token"), { target: { value: "second-token" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() => expect(calls.some((call) => call.request === `PUT /api/settings/connections/${id}/jira`)).toBe(true));
  expect(calls.find((call) => call.request.startsWith("PUT"))?.body).toEqual({
    siteUrl: "https://acme.atlassian.net",
    email: "dev@acme.com",
    apiToken: "second-token",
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
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Jira did not accept");
  expect(screen.getByRole("button", { name: "Remove connection" })).toBeTruthy();
});

it("connects Jira with the normalised site, the email and the token", async () => {
  show();
  await fillJira();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));

  await waitFor(() => expect(calls.find((call) => call.request === "POST /api/settings/connections")).toBeTruthy());
  expect(calls.find((call) => call.request === "POST /api/settings/connections")?.body).toEqual({
    name: "Jira",
    type: "jira",
    siteUrl: "https://acme.atlassian.net",
    email: "ops@acme.com",
    apiToken: "jira-token",
  });
  expect(document.body.textContent).not.toContain("jira-token");
});

it("asks for nothing but the site, the email and the token", async () => {
  show();
  fireEvent.click(await screen.findByRole("tab", { name: /^Jira/ }));
  expect(((await screen.findByLabelText("Site")) as HTMLInputElement).readOnly).toBe(false);
  expect((await screen.findByRole("button", { name: "Connect" })) as HTMLButtonElement).toHaveProperty("disabled", true);
  expect(screen.queryByRole("button", { name: "Load projects" })).toBeNull();
  expect(screen.queryByLabelText("Project")).toBeNull();
  expect(screen.queryByLabelText("Issue type")).toBeNull();
});

it("shows the server's message when Jira refuses the site, email or token", async () => {
  refuse = Response.json({ error: "Jira did not accept the site, email and token" }, { status: 400 });
  show();
  await fillJira();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Jira did not accept");
});

it("asks before replacing the connected tracker, then removes it and connects the other", async () => {
  rows = [row];
  show();
  await fillJira();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  expect(calls.some((call) => call.request === "POST /api/settings/connections")).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "Replace" }));

  await waitFor(() => expect(calls.some((call) => call.request === "POST /api/settings/connections")).toBe(true));
  const writes = calls.map((call) => call.request).filter((request) => !request.startsWith("GET"));
  expect(writes).toEqual([
    "POST /api/settings/connections/jira/check",
    `DELETE /api/settings/connections/${id}`,
    "POST /api/settings/connections",
  ]);
});

it("keeps the connected tracker when Jira refuses the credentials, before removing anything", async () => {
  rows = [row];
  refuseCheck = Response.json({ error: "Jira did not accept the site, email and token" }, { status: 400 });
  show();
  await fillJira();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  fireEvent.click(await screen.findByRole("button", { name: "Replace" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Jira did not accept");
  expect(calls.some((call) => call.request.startsWith("DELETE"))).toBe(false);
  expect(calls.some((call) => call.request === "POST /api/settings/connections")).toBe(false);
  expect(rows).toEqual([row]);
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
  expect(calls.map((call) => call.request).filter((request) => !request.startsWith("GET"))).toEqual([
    "POST /api/settings/connections/linear/check",
    `DELETE /api/settings/connections/${id}`,
    "POST /api/settings/connections",
  ]);
});

it("keeps Jira when Linear refuses the key, before removing anything", async () => {
  rows = [jiraRow];
  refuseCheck = Response.json({ error: "Linear did not accept the key" }, { status: 400 });
  show();
  fireEvent.click(await screen.findByRole("tab", { name: "Linear" }));
  fireEvent.change(await screen.findByLabelText("API key"), { target: { value: "lin_api_x" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  fireEvent.click(await screen.findByRole("button", { name: "Replace" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Linear did not accept");
  expect(calls.some((call) => call.request.startsWith("DELETE"))).toBe(false);
  expect(rows).toEqual([jiraRow]);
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

const alertCall = (request: string) => calls.find((call) => call.request === request);

it("lists alert connections with their host, and never a secret value", async () => {
  alertRows = [alertRow];
  show();

  expect(await screen.findByText("Company SMTP")).toBeTruthy();
  expect(screen.getByText(/smtp\.acme\.com/)).toBeTruthy();
  expect(screen.getByText(/password set/)).toBeTruthy();
});

it("adds an email connection with its config and its password as a secret", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Add connection" }));
  fireEvent.click(screen.getByRole("button", { name: "email" }));
  fireEvent.change(screen.getByLabelText("Connection name"), { target: { value: "Company SMTP" } });
  fireEvent.change(screen.getByLabelText("SMTP host"), { target: { value: "smtp.acme.com" } });
  fireEvent.change(screen.getByLabelText(/SMTP password/), { target: { value: "pw-secret" } });
  expect((screen.getByLabelText(/SMTP password/) as HTMLInputElement).type).toBe("password");
  fireEvent.click(screen.getByRole("button", { name: "Save connection" }));

  await waitFor(() => expect(alertCall("POST /api/settings/alert-connections")).toBeTruthy());
  expect(alertCall("POST /api/settings/alert-connections")?.body).toEqual({
    name: "Company SMTP",
    type: "email",
    config: { host: "smtp.acme.com" },
    secrets: { password: "pw-secret" },
  });
  expect(document.body.textContent).not.toContain("pw-secret");
});

it("edits a connection without resending a secret the admin did not type", async () => {
  alertRows = [alertRow];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Edit Company SMTP" }));
  fireEvent.change(screen.getByLabelText("SMTP host"), { target: { value: "smtp2.acme.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Save connection" }));

  await waitFor(() => expect(alertCall(`PATCH /api/settings/alert-connections/${alertId}`)).toBeTruthy());
  expect(alertCall(`PATCH /api/settings/alert-connections/${alertId}`)?.body).toEqual({
    type: "email",
    name: "Company SMTP",
    config: { host: "smtp2.acme.com", port: "587" },
  });
});

it("removes a connection after confirming, and shows why when channels use it", async () => {
  alertRows = [alertRow];
  refuseAlertDelete = Response.json({ error: "Connection is used by channels" }, { status: 409 });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Remove Company SMTP" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

  expect((await screen.findByRole("alert")).textContent).toContain("Connection is used by channels");
  expect(alertCall(`DELETE /api/settings/alert-connections/${alertId}`)).toBeTruthy();
});
