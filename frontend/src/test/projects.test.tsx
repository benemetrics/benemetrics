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
const stats = { flags: 0, openIssues: [], events: [] };
const projectRoutes = (canWrite: boolean) => ({
  "GET /api/projects/p": { id: "p", name: "Proj", description: "", updatedAt: "", canWrite },
  "GET /api/projects/p/stats": stats,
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

it("drops a project that 404s after the list loaded instead of blanking the page", async () => {
  signIn(["admin"]);
  routes = {
    "GET /api/projects?limit=100": [
      { id: "a", name: "Kept" },
      { id: "gone", name: "Gone" },
    ],
    "GET /api/projects/a/stats": stats,
    "GET /api/projects/gone/apps?limit=100": new Response("", { status: 404 }),
  };
  show("/", "/", <IndexPage />);
  expect(await screen.findByText("Kept")).toBeTruthy();
  expect(screen.queryByText("Gone")).toBeNull();
});

it("shows New project, Duplicate and Delete to admins only", async () => {
  for (const isAdmin of [true, false]) {
    signIn(isAdmin ? ["admin"] : ["dev"]);
    routes = { "GET /api/projects?limit=100": [], ...projectRoutes(true) };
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
    "GET /api/projects/q": {
      id: "q",
      name: "Copy",
      description: "",
      updatedAt: "",
      canWrite: true,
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

it("names a rule's project that sits past the first page of projects", async () => {
  signIn(["admin"]);
  const fillers = Array.from({ length: 100 }, (_, i) => ({ id: `f${i}`, name: `filler ${i}` }));
  routes = {
    "GET /api/projects?limit=100": fillers,
    "GET /api/projects?limit=100&cursor=f99": [{ id: "old", name: "Oldest project" }],
    "GET /api/permissions/rules?limit=100": [
      {
        id: "r",
        name: "rule",
        group: "g",
        projectIds: ["old"],
        isEnabled: true,
        canWrite: false,
        updatedAt: "",
      },
    ],
  };
  show("/", "/", <SettingsPermissionsPage />);
  expect(await screen.findByText("Oldest project")).toBeTruthy();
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
    },
    [`GET /api/projects/${projectId}/stats`]: stats,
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
    "GET /api/projects/p/apps?limit=100": [
      {
        id: "a1",
        projectId: "p",
        name: "web",
        platform: "frontend",
        publicKey: "k",
        updatedAt: "",
      },
    ],
    "GET /api/projects/p/stats": {
      ...stats,
      events: [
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
    },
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
