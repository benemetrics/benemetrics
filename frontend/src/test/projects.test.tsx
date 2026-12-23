import { afterEach, expect, it } from "bun:test";
import type { ReactNode } from "react";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// The DOM must exist before React Testing Library loads.
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { readIdTokenClaims, setSessionTokens } = await import("../lib/api");
const { default: IndexPage } = await import("../routes/index");
const { default: ProjectPage } = await import("../routes/projects.$projectId.index");
const { default: AppLayout } = await import("../routes/projects.$projectId.apps.$appId");
const { default: SettingsPermissionsPage } = await import("../routes/settings.permissions");
const { default: SettingsJobsPage } = await import("../routes/settings.jobs");
const { AlertRules } = await import("../components/alert-rules");

// Every request goes through `routes`: a body, a Response, a promise of
// either (a request still running), or [] when unlisted. A `since` the
// page computes from the clock is keyed as `since=SINCE`.
let routes: Record<string, unknown> = {};
const calls: string[] = [];
const bodies: Record<string, unknown> = {};
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  const key = `${init?.method ?? "GET"} ${path}`.replace(/since=[^&]+/, "since=SINCE");
  calls.push(key);
  if (typeof init?.body === "string") bodies[key] = JSON.parse(init.body);
  if (key.endsWith("/duplication") && !(key in routes))
    return Response.json({}, { status: 404 });
  const out = await routes[key];
  return out instanceof Response ? out : Response.json(out ?? []);
}) as typeof fetch;
afterEach(() => {
  cleanup();
  calls.length = 0;
});

const signIn = (groups: unknown) =>
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups }))}.s` });
const show = (path: string, pattern: string, element: ReactNode) =>
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: pattern, element }], { initialEntries: [path] })}
    />,
  );
const stats = { appCount: 0, openIssues: 0, flags: 0 };
const projectRoutes = (canWrite: boolean) => ({
  "GET /api/projects/p": {
    id: "p",
    name: "Proj",
    description: "",
    updatedAt: "",
    canWrite,
    ...stats,
  },
  "GET /api/projects/p/channels?limit=50": [
    {
      id: "c",
      name: "hook",
      type: "webhook",
      config: {},
      connectionId: null,
      projectId: "p",
      updatedAt: "",
    },
  ],
});

const slackConnection = { id: "0190f5a0-0000-7000-8000-00000000000e", name: "Ops Slack", type: "slack" };

it("asks for an admin when the channel's type has no connection, and offers no submit", async () => {
  signIn(["dev"]);
  routes = projectRoutes(true);
  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  fireEvent.click(await screen.findByText("Add channel"));

  expect(await screen.findByText(/An admin must add a slack connection under Settings/)).toBeTruthy();
  expect((screen.getByText("Add channel", { selector: "button[type=submit]" }) as HTMLButtonElement).disabled).toBe(true);
});

it("adds a channel on a chosen connection with only its own fields", async () => {
  signIn(["dev"]);
  routes = { ...projectRoutes(true), "GET /api/alert-connections?limit=200": [slackConnection] };
  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  fireEvent.click(await screen.findByText("Add channel"));
  await screen.findByRole("option", { name: "Ops Slack" });

  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ops" } });
  fireEvent.change(screen.getByLabelText("Connection"), { target: { value: slackConnection.id } });
  fireEvent.change(screen.getByLabelText("Channel (optional)"), { target: { value: "#ops" } });
  fireEvent.click(screen.getByText("Add channel", { selector: "button[type=submit]" }));

  await waitFor(() => expect(bodies["POST /api/projects/p/channels"]).toEqual({
    name: "Ops",
    connectionId: slackConnection.id,
    config: { channel: "#ops" },
  }));
});

it("never asks a project writer for a credential", async () => {
  signIn(["dev"]);
  routes = projectRoutes(true);
  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  fireEvent.click(await screen.findByText("Add channel"));
  for (const type of ["slack", "email", "pagerduty", "webhook", "rocketchat", "opsgenie", "msteams", "victorops"])
    fireEvent.click(screen.getByText(type, { selector: "button" }));

  expect(document.querySelector("input[type=password]")).toBeNull();
});

it("reads admin from the groups claim the way the backend does", () => {
  for (const [groups, isAdmin] of [
    [["Admin"], true],
    ["dev, admin", true],
    [["dev"], false],
    [undefined, false],
  ] as const) {
    signIn(groups);
    expect(readIdTokenClaims().isAdmin).toBe(isAdmin);
  }
});

it("loads each card's events and apps on their own, each with an inline loader", async () => {
  signIn(["admin"]);
  let answer = (_: unknown) => {};
  routes = {
    "GET /api/projects?limit=24": [
      { id: "a", name: "Kept", description: "", updatedAt: "", ...stats, appCount: 10, openIssues: 3 },
    ],
    "GET /api/projects/a/apps?limit=8": [{ id: "x", name: "web" }],
    "GET /api/projects/a/events/count?since=SINCE": new Promise((resolve) => (answer = resolve)),
  };
  show("/", "/", <IndexPage />);
  expect(await screen.findByText("Kept")).toBeTruthy();
  expect(screen.getByText("10 apps")).toBeTruthy();
  expect(screen.getByText("3 open issues")).toBeTruthy();
  // A card names the first apps and counts the rest, while its events load.
  expect(await screen.findByText("web")).toBeTruthy();
  expect(screen.getByText("+9 more")).toBeTruthy();
  expect(screen.getByLabelText("Loading")).toBeTruthy();
  answer({ count: 7 });
  expect(await screen.findByText("7 events 24h")).toBeTruthy();
  expect(screen.queryByLabelText("Loading")).toBeNull();
  expect([...calls].sort()).toEqual([
    "GET /api/projects/a/apps?limit=8",
    "GET /api/projects/a/events/count?since=SINCE",
    "GET /api/projects?limit=24",
  ]);
});

it("ends a card's loaders on a 404, and asks no apps of a project without any", async () => {
  signIn(["dev"]);
  routes = {
    "GET /api/projects?limit=24": [
      { id: "e", name: "Empty", description: "", updatedAt: "", ...stats },
    ],
    "GET /api/projects/e/events/count?since=SINCE": Response.json("", { status: 404 }),
  };
  show("/", "/", <IndexPage />);
  // Gone while the page was open: a dash, not a spinner that never stops.
  expect(await screen.findByText("—")).toBeTruthy();
  expect(screen.queryByLabelText("Loading")).toBeNull();
  expect(calls).not.toContain("GET /api/projects/e/apps?limit=8");
});

it("loads a project's apps a page at a time, each page with its releases", async () => {
  signIn(["dev"]);
  const app = (id: string) => ({
    id,
    name: `App ${id}`,
    platform: "web",
    openIssues: id === "100" ? 1000 : 0,
  });
  const first = Array.from({ length: 48 }, (_, i) => app(String(100 + i)));
  routes = {
    ...projectRoutes(false),
    "GET /api/projects/p/apps?limit=48": first,
    [`GET /api/projects/p/releases?${first.map(({ id }) => `appIds=${id}`).join("&")}`]: [
      { appId: "100", release: "2.0" },
    ],
    "GET /api/projects/p/apps?limit=48&cursor=147": [app("200")],
    "GET /api/projects/p/releases?appIds=200": Response.json({}, { status: 500 }),
  };
  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  expect(await screen.findByText("2.0")).toBeTruthy();
  expect(screen.getByText("1,000+")).toBeTruthy();
  fireEvent.click(await screen.findByText("Load more apps"));
  expect(await screen.findByText("App 200")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("Load more apps")).toBeNull());
  expect(screen.getAllByText(/^App /)).toHaveLength(49);
  // The second page's releases failed: a dash, the first page's stay.
  expect(await screen.findByText("—")).toBeTruthy();
  expect(screen.getByText("2.0")).toBeTruthy();
});

it("loads the next page of projects after the last one shown", async () => {
  signIn(["dev"]);
  const project = (id: string) => ({
    id,
    name: `Project ${id}`,
    description: "",
    updatedAt: "",
    ...stats,
  });
  const first = Array.from({ length: 24 }, (_, i) => project(String(99 - i)));
  routes = {
    "GET /api/projects?limit=24": first,
    "GET /api/projects?limit=24&cursor=76": [project("1")],
  };
  show("/", "/", <IndexPage />);
  fireEvent.click(await screen.findByText("Load more projects"));
  expect(await screen.findByText("Project 1")).toBeTruthy();
  // A short page is the last: the button goes, and every project shows once.
  await waitFor(() => expect(screen.queryByText("Load more projects")).toBeNull());
  expect(screen.getAllByText(/^Project /)).toHaveLength(25);
});

it("shows New project, Duplicate and Delete to admins only", async () => {
  for (const isAdmin of [true, false]) {
    signIn(isAdmin ? ["admin"] : ["dev"]);
    routes = {
      "GET /api/projects?limit=24": [],
      ...projectRoutes(true),
    };
    show("/", "/", <IndexPage />);
    await screen.findByText(/No projects yet/);
    expect(!!screen.queryByText("New project")).toBe(isAdmin);
    cleanup();
    show("/projects/p", "/projects/:projectId", <ProjectPage />);
    await screen.findByLabelText("Edit project");
    expect(!!screen.queryByLabelText("Duplicate project")).toBe(isAdmin);
    expect(!!screen.queryByLabelText("Delete project")).toBe(isAdmin);
    cleanup();
  }
});

it("disables or hides write actions for a read-only user", async () => {
  signIn(["dev"]);
  for (const canWrite of [true, false]) {
    routes = projectRoutes(canWrite);
    show("/projects/p", "/projects/:projectId", <ProjectPage />);
    await screen.findByLabelText("Edit hook");
    for (const label of ["Edit project", "Send test to hook", "Edit hook", "Delete hook"])
      expect((screen.getByLabelText(label) as HTMLButtonElement).disabled).toBe(!canWrite);
    expect(!!screen.queryByText("New app")).toBe(canWrite);
    cleanup();
  }
});

it("offers the tracker link to writers of a project when a tracker is connected", async () => {
  signIn(["dev"]);
  for (const canWrite of [true, false]) {
    routes = {
      ...projectRoutes(canWrite),
      "GET /api/tracker": { type: "jira", siteUrl: "https://acme.atlassian.net" },
      "GET /api/projects/p/tracker-link": Response.json("", { status: 404 }),
      "GET /api/projects/p/tracker-options": [{ id: "10000", key: "OPS", name: "Ops" }],
    };
    show("/projects/p", "/projects/:projectId", <ProjectPage />);
    await screen.findByLabelText("Edit hook");
    if (canWrite) expect(await screen.findByLabelText("Jira project")).toBeTruthy();
    else {
      await waitFor(() => expect(calls).toContain("GET /api/tracker"));
      expect(screen.queryByLabelText("Jira project")).toBeNull();
    }
    cleanup();
    calls.length = 0;
  }
});

it("duplicates once on a double click", async () => {
  signIn(["admin"]);
  routes = { ...projectRoutes(true), "POST /api/projects/p/duplicate": { id: "copy" } };
  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  const button = await screen.findByLabelText("Duplicate project");
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(calls).toContain("POST /api/projects/p/duplicate"));
  expect(calls.filter((call) => call === "POST /api/projects/p/duplicate")).toHaveLength(1);
});

it("shows copy progress and reloads the project and apps after it finishes", async () => {
  signIn(["admin"]);
  routes = {
    ...projectRoutes(true),
    "GET /api/projects/p/duplication": { copied: 2, remaining: 3 },
    "GET /api/projects/p/apps?limit=48": [],
  };
  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  expect(await screen.findByText("2 of 5")).toBeTruthy();
  expect(screen.queryByText(/No apps yet/)).toBeNull();
  routes["GET /api/projects/p/duplication"] = Response.json({}, { status: 404 });
  await waitFor(() => expect(calls.filter((call) => call === "GET /api/projects/p/duplication").length).toBeGreaterThan(1), { timeout: 5000 });
  await waitFor(() => expect(!!screen.queryByText("2 of 5")).toBe(false));
  await waitFor(() => expect(calls.filter((call) => call === "GET /api/projects/p").length).toBeGreaterThan(1));
  expect(calls.filter((call) => call === "GET /api/projects/p/apps?limit=48").length).toBeGreaterThan(1);
});

it("shows a failing job and its last error", async () => {
  signIn(["admin"]);
  routes = {
    "GET /api/jobs?limit=50": [{
      id: "j", name: "project.delete", payload: { projectId: "p" },
      attempts: 3, runAfter: "2026-01-01T00:00:00.000Z", lastError: "database unavailable",
    }],
  };
  show("/settings/jobs", "/settings/jobs", <SettingsJobsPage />);
  expect(await screen.findByText("database unavailable")).toBeTruthy();
  expect(screen.getByText("project.delete")).toBeTruthy();
  expect(screen.getByText("attempts: 3")).toBeTruthy();
});

it("opens no form of the source project on its copy", async () => {
  signIn(["admin"]);
  routes = {
    ...projectRoutes(true),
    "POST /api/projects/p/duplicate": { id: "q" },
    "GET /api/projects/q": {
      id: "q",
      name: "Copy",
      description: "",
      updatedAt: "",
      canWrite: true,
      ...stats,
    },
  };
  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  fireEvent.click(await screen.findByLabelText("Edit project"));
  fireEvent.click(screen.getByLabelText("Edit hook"));
  fireEvent.click(screen.getByLabelText("Duplicate project"));
  await screen.findByText("Copy", { selector: "h1" });
  expect((screen.getByLabelText("Project name") as HTMLInputElement).value).toBe("Copy");
  expect(screen.queryByText("Edit alert channel")).toBeNull();
});

const rule = {
  id: "r",
  name: "rule",
  group: "g",
  projectCount: 1,
  projects: [{ id: "old", name: "Oldest project" }],
  isEnabled: true,
  canWrite: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const RULES = "GET /api/permissions/rules?limit=50";
const SEARCH = "GET /api/projects/search?q=&limit=50&source=r";

it("names a rule's first projects without loading every project", async () => {
  signIn(["admin"]);
  routes = { [RULES]: [rule] };
  show("/", "/", <SettingsPermissionsPage />);
  expect(await screen.findByText("Oldest project")).toBeTruthy();
  expect(calls.some((call) => call.startsWith("GET /api/projects"))).toBe(false);
});

it("counts the links past the chips and lists them all on the Linked tab", async () => {
  signIn(["admin"]);
  const projects = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: `Chip ${i}` }));
  routes = {
    [RULES]: [{ ...rule, projectCount: 12, projects }],
    "GET /api/permissions/rules/r/projects?limit=50": [
      ...projects,
      { id: "p8", name: "Ninth project" },
    ],
  };
  show("/", "/", <SettingsPermissionsPage />);
  expect(await screen.findAllByText(/^Chip /)).toHaveLength(8);
  fireEvent.click(screen.getByText("+4 more"));
  expect(await screen.findByText("Ninth project")).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Linked (12)" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  // No search box: the All tab finds a project by name.
  expect(screen.queryByLabelText("Search projects")).toBeNull();
});

it("searches projects as the admin types and adds the one picked", async () => {
  signIn(["admin"]);
  routes = {
    [RULES]: [rule],
    "GET /api/projects/search?q=al&limit=50&source=r": [
      { id: "a", name: "Alpha", linked: false },
    ],
  };
  show("/", "/", <SettingsPermissionsPage />);
  fireEvent.click(await screen.findByLabelText("Add project to rule"));
  fireEvent.change(await screen.findByLabelText("Search projects"), {
    target: { value: " al" },
  });
  fireEvent.click(await screen.findByText("Alpha"));
  await waitFor(() => expect(calls).toContain("PATCH /api/permissions/rules/r"));
  // The empty search came first: it lists every project, marking the rule's.
  expect(calls).toContain(SEARCH);
});

it("reloads only the changed row, keeping the picker open", async () => {
  signIn(["admin"]);
  routes = {
    [RULES]: [rule],
    [SEARCH]: [{ id: "a", name: "Alpha", linked: false }],
    "PATCH /api/permissions/rules/r": {},
    "GET /api/permissions/rules/r": {
      ...rule,
      projectCount: 2,
      projects: [...rule.projects, { id: "a", name: "Alpha" }],
      updatedAt: "2026-01-02T00:00:00.000Z",
    },
  };
  show("/", "/", <SettingsPermissionsPage />);
  fireEvent.click(await screen.findByLabelText("Add project to rule"));
  fireEvent.click(await screen.findByText("Alpha"));
  expect(await screen.findByRole("tab", { name: "Linked (2)" })).toBeTruthy();
  expect(calls.filter((call) => call === RULES)).toHaveLength(1);
  expect(screen.getByLabelText("Search projects")).toBeTruthy();
});

it("locks a project until its save answers", async () => {
  signIn(["admin"]);
  let answer!: (response: Response) => void;
  routes = {
    [RULES]: [rule],
    [SEARCH]: [{ id: "a", name: "Alpha", linked: false }],
    "PATCH /api/permissions/rules/r": new Promise<Response>((resolve) => (answer = resolve)),
  };
  show("/", "/", <SettingsPermissionsPage />);
  fireEvent.click(await screen.findByLabelText("Add project to rule"));
  const alpha = (await screen.findByText("Alpha")).closest("button")!;
  fireEvent.click(alpha);
  await waitFor(() => expect(alpha.disabled).toBe(true));
  // A second click while the first is saving sends nothing.
  fireEvent.click(alpha);
  expect(calls.filter((call) => call.startsWith("PATCH"))).toHaveLength(1);
  answer(Response.json({}));
  await waitFor(() => expect(alpha.disabled).toBe(false));
});

it("locks a switch on its new value until the save answers", async () => {
  signIn(["admin"]);
  let answer!: (response: Response) => void;
  routes = {
    [RULES]: [rule],
    "PATCH /api/permissions/rules/r": new Promise<Response>((resolve) => (answer = resolve)),
    "GET /api/permissions/rules/r": { ...rule, isEnabled: false, updatedAt: "2026-01-02T00:00:00.000Z" },
  };
  show("/", "/", <SettingsPermissionsPage />);
  const enabled = await screen.findByLabelText("Enabled for rule");
  fireEvent.click(enabled);
  await waitFor(() => expect(enabled.getAttribute("aria-checked")).toBe("false"));
  expect((enabled as HTMLButtonElement).disabled).toBe(true);
  answer(Response.json({}));
  await waitFor(() => expect((enabled as HTMLButtonElement).disabled).toBe(false));
  expect(enabled.getAttribute("aria-checked")).toBe("false");
});

it("unmarks a picked project again when the save fails", async () => {
  signIn(["admin"]);
  routes = {
    [RULES]: [rule],
    [SEARCH]: [{ id: "a", name: "Alpha", linked: false }],
    "PATCH /api/permissions/rules/r": Response.json({ error: "down" }, { status: 500 }),
  };
  show("/", "/", <SettingsPermissionsPage />);
  fireEvent.click(await screen.findByLabelText("Add project to rule"));
  const alpha = (await screen.findByText("Alpha")).closest("button")!;
  fireEvent.click(alpha);
  await waitFor(() => expect(calls).toContain("PATCH /api/permissions/rules/r"));
  await waitFor(() => expect(alpha.getAttribute("aria-checked")).toBe("false"));
});

it("finds a user by identity and edits the one picked", async () => {
  signIn(["admin"]);
  const grant = {
    id: "g",
    identityId: "ana@example.com",
    label: null,
    projectCount: 0,
    projects: [],
    isEnabled: true,
    canWrite: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  routes = { "GET /api/permissions/grants?q=an&limit=50": [grant] };
  show("/", "/", <SettingsPermissionsPage />);
  fireEvent.change(await screen.findByLabelText("Search users"), { target: { value: "an" } });
  fireEvent.click(await screen.findByText("ana@example.com"));
  expect(await screen.findByLabelText("Allow project for ana@example.com")).toBeTruthy();
  // The users are searched, never all loaded: the empty search came first.
  expect(calls).toContain("GET /api/permissions/grants?q=&limit=50");
});

it("names a rule's channels and loads more rules a page at a time", async () => {
  signIn(["dev"]);
  const alertRule = (id: string) => ({
    id,
    name: `Rule ${id}`,
    trigger: "new_issue",
    metric: null,
    operator: null,
    threshold: null,
    windowSeconds: null,
    measurement: null,
    percentile: null,
    appId: "x",
    channels: id === "99" ? [{ id: "c", name: "Pager" }] : [],
    isEnabled: true,
    lastTriggeredAt: null,
    updatedAt: "",
  });
  routes = {
    "GET /api/apps/x/rules?limit=50": Array.from({ length: 50 }, (_, i) => alertRule(String(99 - i))),
    "GET /api/apps/x/rules?limit=50&cursor=50": [alertRule("1")],
  };
  show("/", "/", <AlertRules appId="x" projectId="p" canWrite />);
  // Named by the rule itself: the project's channels are not looked up.
  expect(await screen.findByText("Pager")).toBeTruthy();
  fireEvent.click(screen.getByText("Load more rules"));
  expect(await screen.findByText("Rule 1")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("Load more rules")).toBeNull());
  expect(screen.getAllByText(/^Rule /)).toHaveLength(51);
});

it("renders Not Found for a malformed project or app id", async () => {
  // The router is a module singleton: later paths go through popstate.
  const navigate = (path: string) => {
    history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };
  const projectId = crypto.randomUUID();
  history.replaceState(null, "", "/projects/abc");
  const { App } = await import("../App");
  render(<App />);
  expect(await screen.findByText(/No route matched/)).toBeTruthy();

  signIn(["admin"]);
  routes = {
    [`GET /api/projects/${projectId}`]: {
      id: projectId,
      name: "Valid project",
      description: "",
      updatedAt: "",
      canWrite: true,
      ...stats,
    },
  };
  navigate(`/projects/${projectId}`);
  expect(await screen.findAllByText("Valid project")).not.toHaveLength(0);
  expect(screen.queryByText(/No route matched/)).toBeNull();

  navigate(`/projects/${projectId}/apps/abc`);
  expect(await screen.findByText(/No route matched/)).toBeTruthy();
});

it("shows each app's crash-free sessions and 24h trend on its card", async () => {
  signIn(["dev"]);
  routes = {
    ...projectRoutes(false),
    "GET /api/projects/p/apps?limit=48": [
      {
        id: "a1",
        projectId: "p",
        name: "web",
        platform: "frontend",
        publicKey: "k",
        updatedAt: "",
      },
    ],
    "GET /api/projects/p/releases?appIds=a1": [
        {
          appId: "a1",
          events24h: 3,
          release: "1.0.0",
          sessionCount: 4,
          crashedSessionCount: 1,
          trend: [
            {
              bucketStart: new Date(
                Math.floor(Date.now() / 3_600_000) * 3_600_000,
              ).toISOString(),
              count: 3,
            },
          ],
        },
    ],
  };
  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  expect(await screen.findByText("75%")).toBeTruthy();
  const trend = screen.getByLabelText("web: events in the last 24 hours");
  expect(trend.querySelectorAll("rect")).toHaveLength(24);
});

it("names the browser tab after the page", async () => {
  signIn(["admin"]);
  routes = { "GET /api/projects?limit=100": [], ...projectRoutes(true) };
  show("/", "/", <IndexPage />);
  await waitFor(() => expect(document.title).toBe("Projects — benemetrics"));
  cleanup();

  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  await waitFor(() => expect(document.title).toBe("Proj — benemetrics"));
  cleanup();

  show("/", "/", <SettingsPermissionsPage />);
  await waitFor(() => expect(document.title).toBe("Permissions — benemetrics"));
});

it("opens a project from its card with what the list already holds, while its own request runs", async () => {
  signIn(["dev"]);
  routes = {
    "GET /api/projects?limit=24": [
      { id: "k", name: "Kept", description: "Known", updatedAt: "", ...stats, appCount: 4, openIssues: 3 },
    ],
    "GET /api/projects/k": new Promise(() => {}),
    "GET /api/projects/k/events/count?since=SINCE": { count: 0 },
  };
  const router = createMemoryRouter(
    [
      { path: "/", element: <IndexPage /> },
      { path: "/projects/:projectId", element: <ProjectPage /> },
    ],
    { initialEntries: ["/"] },
  );
  render(<RouterProvider router={router} />);
  fireEvent.click(await screen.findByText("Kept"));
  expect(await screen.findByRole("heading", { level: 1, name: "Kept" })).toBeTruthy();
  expect(screen.getByText("Known")).toBeTruthy();
  expect(screen.getByText("3")).toBeTruthy();
  expect(screen.queryByText("Loading project…")).toBeNull();
});

it("opens an app from its card with its name, platform and tabs, while its own request runs", async () => {
  signIn(["dev"]);
  routes = {
    ...projectRoutes(false),
    "GET /api/projects/p/apps?limit=48": [
      { id: "a1", name: "Kept app", platform: "frontend", openIssues: 2 },
    ],
    "GET /api/apps/a1": new Promise(() => {}),
  };
  const router = createMemoryRouter(
    [
      { path: "/projects/:projectId", element: <ProjectPage /> },
      {
        path: "/projects/:projectId/apps/:appId",
        element: <AppLayout />,
        children: [{ path: "releases", element: <p>releases page</p> }],
      },
    ],
    { initialEntries: ["/projects/p"] },
  );
  render(<RouterProvider router={router} />);
  fireEvent.click(await screen.findByText("Kept app"));
  expect(await screen.findByRole("heading", { level: 1, name: "Kept app" })).toBeTruthy();
  expect(screen.getByText("frontend")).toBeTruthy();
  expect(screen.getByText("Proj")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Releases" })).toBeTruthy();
  expect(screen.getByLabelText("Loading")).toBeTruthy();
  expect(screen.queryByText("Loading app…")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Releases" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/projects/p/apps/a1/releases"));
  expect(screen.getByRole("heading", { level: 1, name: "Kept app" })).toBeTruthy();
  expect(screen.queryByText("Loading app…")).toBeNull();
});
