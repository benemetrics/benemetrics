import { afterEach, expect, it } from "bun:test";
import type { ReactNode } from "react";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// The DOM must exist before React Testing Library loads.
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { readIdTokenClaims, setSessionTokens } = await import("../lib/api");
const { default: IndexPage } = await import("../routes/index");
const { default: ProjectPage } = await import("../routes/projects.$projectId.index");
const { default: SettingsPermissionsPage } = await import("../routes/settings.permissions");

// Every request goes through `routes`: a body, a Response, or [] when unlisted.
let routes: Record<string, unknown> = {};
const calls: string[] = [];
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  const key = `${init?.method ?? "GET"} ${path}`;
  calls.push(key);
  const out = routes[key];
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
const stats = { appCount: 0, openIssues: 0, flags: 0, apps: [] };
const projectRoutes = (canWrite: boolean) => ({
  "GET /api/projects/p/overview": {
    id: "p",
    name: "Proj",
    description: "",
    updatedAt: "",
    canWrite,
    ...stats,
  },
  "GET /api/projects/p/channels?limit=100": [
    {
      id: "c",
      name: "hook",
      type: "webhook",
      config: {},
      secretsConfigured: [],
      projectId: "p",
      updatedAt: "",
    },
  ],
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

it("loads the project overview in one request", async () => {
  signIn(["admin"]);
  routes = {
    "GET /api/projects/overview?limit=24": {
      projects: [
        {
          id: "a",
          name: "Kept",
          description: "",
          updatedAt: "",
          appCount: 10,
          openIssues: 3,
          apps: [{ id: "x", name: "web" }],
        },
      ],
      events: [{ projectId: "a", events24h: 7 }],
    },
  };
  show("/", "/", <IndexPage />);
  expect(await screen.findByText("Kept")).toBeTruthy();
  expect(screen.getByText("10 apps")).toBeTruthy();
  expect(screen.getByText("3 open issues")).toBeTruthy();
  expect(screen.getByText("7 events 24h")).toBeTruthy();
  // A card names the first apps and counts the rest.
  expect(screen.getByText("web")).toBeTruthy();
  expect(screen.getByText("+9 more")).toBeTruthy();
  expect(calls).toEqual(["GET /api/projects/overview?limit=24"]);
});

it("loads a project's apps a page at a time, with their releases", async () => {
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
    "GET /api/projects/p/overview/apps?limit=48": {
      apps: first,
      releases: [{ appId: "100", release: "2.0" }],
    },
    "GET /api/projects/p/overview/apps?limit=48&cursor=147": {
      apps: [app("200")],
      releases: [],
    },
  };
  show("/projects/p", "/projects/:projectId", <ProjectPage />);
  expect(await screen.findByText("2.0")).toBeTruthy();
  expect(screen.getByText("1,000+")).toBeTruthy();
  fireEvent.click(await screen.findByText("Load more apps"));
  expect(await screen.findByText("App 200")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("Load more apps")).toBeNull());
  expect(screen.getAllByText(/^App /)).toHaveLength(49);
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
    "GET /api/projects/overview?limit=24": { projects: first, events: [] },
    "GET /api/projects/overview?limit=24&cursor=76": { projects: [project("1")], events: [] },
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
      "GET /api/projects/overview?limit=24": { projects: [], events: [] },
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

it("opens no form of the source project on its copy", async () => {
  signIn(["admin"]);
  routes = {
    ...projectRoutes(true),
    "POST /api/projects/p/duplicate": { id: "q" },
    "GET /api/projects/q/overview": {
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
  projects: [{ id: "old", name: "Oldest project" }],
  isEnabled: true,
  canWrite: false,
  updatedAt: "",
};

it("names a rule's projects without loading every project", async () => {
  signIn(["admin"]);
  routes = { "GET /api/permissions/rules?limit=100": [rule] };
  show("/", "/", <SettingsPermissionsPage />);
  expect(await screen.findByText("Oldest project")).toBeTruthy();
  expect(calls.some((call) => call.startsWith("GET /api/projects"))).toBe(false);
});

it("searches projects as the admin types and adds the one picked", async () => {
  signIn(["admin"]);
  routes = {
    "GET /api/permissions/rules?limit=100": [rule],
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
  expect(calls).toContain("GET /api/projects/search?q=&limit=50&source=r");
});

it("keeps the picker open across a save and its reload", async () => {
  signIn(["admin"]);
  routes = {
    "GET /api/permissions/rules?limit=100": [rule],
    "GET /api/projects/search?q=&limit=50&source=r": [
      { id: "a", name: "Alpha", linked: false },
    ],
    "PATCH /api/permissions/rules/r": {},
  };
  show("/", "/", <SettingsPermissionsPage />);
  fireEvent.click(await screen.findByLabelText("Add project to rule"));
  fireEvent.click(await screen.findByText("Alpha"));
  await waitFor(() =>
    expect(calls.filter((call) => call.startsWith("GET /api/permissions/rules"))).toHaveLength(2),
  );
  expect(screen.queryByText("Loading permissions…")).toBeNull();
  expect(screen.getByLabelText("Search projects")).toBeTruthy();
});

it("unmarks a picked project again when the save fails", async () => {
  signIn(["admin"]);
  routes = {
    "GET /api/permissions/rules?limit=100": [rule],
    "GET /api/projects/search?q=&limit=50&source=r": [
      { id: "a", name: "Alpha", linked: false },
    ],
    "PATCH /api/permissions/rules/r": Response.json({ error: "down" }, { status: 500 }),
  };
  show("/", "/", <SettingsPermissionsPage />);
  fireEvent.click(await screen.findByLabelText("Add project to rule"));
  const alpha = (await screen.findByText("Alpha")).closest("button")!;
  fireEvent.click(alpha);
  await waitFor(() => expect(calls).toContain("PATCH /api/permissions/rules/r"));
  await waitFor(() => expect(alpha.getAttribute("aria-checked")).toBe("false"));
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
    [`GET /api/projects/${projectId}/overview`]: {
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
