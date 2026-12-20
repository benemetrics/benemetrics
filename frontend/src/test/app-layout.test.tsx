import { afterEach, expect, it, spyOn } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { act, cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { default: AppLayout } = await import("@/routes/projects.$projectId.apps.$appId");
const { setSessionTokens } = await import("@/lib/api");
const signIn = (groups: string[]) =>
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups }))}.s` });

const app = (id: string) => ({
  id,
  projectId: "p",
  name: `app ${id}`,
  platform: "frontend",
  publicKey: "k",
  logConfig: null,
  updatedAt: new Date().toISOString(),
});

const routes: Record<string, unknown> = {
  "GET /api/projects/p": { id: "p", name: "project" },
  "GET /api/apps/a1": app("a1"),
  "GET /api/apps/a2": app("a2"),
  "GET /api/apps/a1/source-map-token": {
    id: "t",
    appId: "a1",
    tokenPrefix: "smt_1234",
    lastUsedAt: null,
  },
  "GET /api/apps/a2/source-map-token": {
    id: "t",
    appId: "a2",
    tokenPrefix: "smt_5678",
    lastUsedAt: null,
  },
  "POST /api/apps/a1/source-map-token/rotate": { token: "smt_secret_of_a1" },
  "GET /api/apps/a1/query-key": { tokenPrefix: "bmq_1234", lastUsedAt: null },
  "GET /api/apps/s1/query-key": { tokenPrefix: "bmq_5678", lastUsedAt: null },
};

const requested: string[] = [];
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  requested.push(path);
  return Response.json(routes[`${init?.method ?? "GET"} ${path}`]);
}) as typeof fetch;

afterEach(cleanup);

it("does not show an app's freshly rotated token on another app", async () => {
  signIn(["admin"]);
  const router = createMemoryRouter(
    [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
    { initialEntries: ["/projects/p/apps/a1"] },
  );
  render(<RouterProvider router={router} />);

  fireEvent.click(await screen.findByLabelText("Rotate source map token"));
  fireEvent.click(await screen.findByRole("button", { name: "Rotate token" }));
  expect(await screen.findByText("smt_secret_of_a1")).toBeTruthy();

  await act(() => router.navigate("/projects/p/apps/a2"));
  await screen.findByText("smt_5678…");
  expect(screen.queryByText("smt_secret_of_a1")).toBeNull();
});

it("keeps the API key off the app page and puts an API tab there for admins", async () => {
  signIn(["admin"]);
  const router = createMemoryRouter(
    [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
    { initialEntries: ["/projects/p/apps/a1"] },
  );
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { name: "app a1" });

  expect(screen.getByRole("link", { name: "API" }).getAttribute("href")).toBe(
    "/projects/p/apps/a1/api",
  );
  expect(screen.queryByText("API key")).toBeNull();
  expect(screen.queryByText("bmq_1234…")).toBeNull();
});

it("redirects a tab the app's platform lacks to the app's issues", async () => {
  routes["GET /api/apps/s1"] = { ...app("s1"), platform: "service" };
  routes["GET /api/apps/s1/source-map-token"] = null;
  const page = (name: string) => <p>{name} page</p>;
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId/apps/:appId",
        element: <AppLayout />,
        children: [
          { index: true, element: page("issues") },
          { path: "log-setup", element: page("log setup") },
          { path: "releases", element: page("releases") },
        ],
      },
    ],
    { initialEntries: ["/projects/p/apps/a1/log-setup"] },
  );
  render(<RouterProvider router={router} />);
  await screen.findByText("issues page");
  expect(router.state.location.pathname).toBe("/projects/p/apps/a1");

  await act(() => router.navigate("/projects/p/apps/a1/log-setup/"));
  await screen.findByText("issues page");
  expect(router.state.location.pathname).toBe("/projects/p/apps/a1");

  await act(() => router.navigate("/projects/p/apps/s1/releases"));
  await screen.findByText("issues page");
  expect(router.state.location.pathname).toBe("/projects/p/apps/s1");

  await act(() => router.navigate("/projects/p/apps/s1/log-setup"));
  expect(await screen.findByText("log setup page")).toBeTruthy();
});

it("shows the app's write actions only with write access to its project", async () => {
  routes["GET /api/projects/w"] = { id: "w", name: "writable", canWrite: true };
  routes["GET /api/apps/w1"] = { ...app("w1"), projectId: "w" };
  routes["GET /api/apps/w1/source-map-token"] = null;
  const writeButtons = () =>
    ["Edit app", "Delete app", "Rotate DSN public key"].map(
      (label) => screen.queryByLabelText(label) !== null,
    );
  const router = createMemoryRouter(
    [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
    { initialEntries: ["/projects/p/apps/a1"] },
  );
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { name: "app a1" });
  expect(writeButtons()).toEqual([false, false, false]);

  await act(() => router.navigate("/projects/w/apps/w1"));
  await screen.findByRole("heading", { name: "app w1" });
  expect(writeButtons()).toEqual([true, true, true]);
});

it("skips the source map token for non-admins", async () => {
  signIn(["dev"]);
  requested.length = 0;
  const router = createMemoryRouter(
    [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
    { initialEntries: ["/projects/p/apps/a1"] },
  );
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { name: "app a1" });
  expect(screen.queryByText("Source map token")).toBeNull();
  expect(requested).not.toContain("/api/apps/a1/source-map-token");
});

it("gives the API tab to admins of any app and sends everyone else to the issues", async () => {
  routes["GET /api/apps/s1"] = { ...app("s1"), platform: "service" };
  routes["GET /api/apps/s1/source-map-token"] = null;
  const open = (path: string) => {
    const router = createMemoryRouter(
      [
        {
          path: "/projects/:projectId/apps/:appId",
          element: <AppLayout />,
          children: [
            { index: true, element: <p>issues page</p> },
            { path: "api", element: <p>api page</p> },
          ],
        },
      ],
      { initialEntries: [path] },
    );
    render(<RouterProvider router={router} />);
    return router;
  };

  signIn(["admin"]);
  open("/projects/p/apps/s1/api");
  expect(await screen.findByText("api page")).toBeTruthy();
  expect(screen.getByRole("link", { name: "API" })).toBeTruthy();
  cleanup();

  signIn(["dev"]);
  const router = open("/projects/p/apps/a1/api");
  await screen.findByText("issues page");
  expect(router.state.location.pathname).toBe("/projects/p/apps/a1");
  expect(screen.queryByRole("link", { name: "API" })).toBeNull();
});

it("keeps a late rotate-key response off the app navigated to", async () => {
  routes["GET /api/projects/w"] = { id: "w", name: "writable", canWrite: true };
  routes["GET /api/apps/w1"] = { ...app("w1"), projectId: "w" };
  routes["GET /api/apps/w2"] = { ...app("w2"), projectId: "w" };
  let respond = (_: Response) => {};
  const served = globalThis.fetch;
  globalThis.fetch = ((path: string, init?: RequestInit) =>
    path === "/api/apps/w1/rotate-key"
      ? new Promise<Response>((resolve) => (respond = resolve))
      : served(path, init)) as typeof fetch;
  try {
    const router = createMemoryRouter(
      [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
      { initialEntries: ["/projects/w/apps/w1"] },
    );
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByLabelText(/^Rotate .* public key$/));
    fireEvent.click(await screen.findByRole("button", { name: "Rotate key" }));
    await act(() => router.navigate("/projects/w/apps/w2"));
    await screen.findByRole("heading", { name: "app w2" });
    await act(async () => respond(Response.json({ ...app("w1"), publicKey: "new" })));
    expect(screen.getByRole("heading", { name: "app w2" })).toBeTruthy();
  } finally {
    globalThis.fetch = served;
  }
});

it("shows the app's crash-free sessions beneath its name, SDK apps only", async () => {
  signIn(["dev"]);
  routes["GET /api/apps/a1/crash-free"] = { sessionCount: 4, crashedSessionCount: 1 };
  routes["GET /api/apps/s1"] = { ...app("s1"), platform: "service" };
  requested.length = 0;
  const router = createMemoryRouter(
    [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
    { initialEntries: ["/projects/p/apps/a1"] },
  );
  render(<RouterProvider router={router} />);
  expect(await screen.findByText("crash-free 75%")).toBeTruthy();

  // A service app sends no sessions: no pill, and no request for one.
  await act(() => router.navigate("/projects/p/apps/s1"));
  await screen.findByRole("heading", { name: "app s1" });
  expect(screen.queryByText(/crash-free/)).toBeNull();
  expect(requested).not.toContain("/api/apps/s1/crash-free");
});

it("hands the project it already loaded to the project page through the breadcrumb", async () => {
  const router = createMemoryRouter(
    [
      { path: "/projects/:projectId/apps/:appId", element: <AppLayout /> },
      { path: "/projects/:projectId", element: <p>project page</p> },
    ],
    { initialEntries: ["/projects/p/apps/a1"] },
  );
  render(<RouterProvider router={router} />);

  fireEvent.click(await screen.findByRole("link", { name: "project" }));
  await screen.findByText("project page");
  expect(router.state.location.state).toEqual(routes["GET /api/projects/p"]);
});

it("switches an SDK app's ingest line between the Sentry DSN and the OpenTelemetry URL", async () => {
  const router = createMemoryRouter(
    [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
    { initialEntries: ["/projects/p/apps/a1"] },
  );
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { name: "app a1" });
  expect(screen.getByLabelText("Copy DSN").textContent).toContain("http://k@localhost/1");

  fireEvent.click(screen.getByRole("tab", { name: "OpenTelemetry" }));
  expect(screen.getByLabelText("Copy OTLP traces URL").textContent).toContain(
    "http://localhost/api/1/otlp/v1/traces?sentry_key=k",
  );
  expect(screen.getByLabelText("Copy OTLP metrics URL").textContent).toContain(
    "http://localhost/api/1/otlp/v1/metrics?sentry_key=k",
  );
  expect(screen.queryByLabelText("Copy DSN")).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Sentry DSN" }));
  expect(screen.getByLabelText("Copy DSN")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "OpenTelemetry" }));
  await act(() => router.navigate("/projects/p/apps/a2"));
  await screen.findByRole("heading", { name: "app a2" });
  expect(screen.getByLabelText("Copy DSN")).toBeTruthy();
});

it("shows a service app the three OpenTelemetry URLs, without tabs or a log URL", async () => {
  routes["GET /api/apps/s1"] = { ...app("s1"), platform: "service" };
  const router = createMemoryRouter(
    [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
    { initialEntries: ["/projects/p/apps/s1"] },
  );
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { name: "app s1" });
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.queryByLabelText("Copy Log ingest URL")).toBeNull();
  for (const signal of ["traces", "metrics", "logs"])
    expect(screen.getByLabelText(`Copy OTLP ${signal} URL`).textContent).toContain(
      `http://localhost/api/1/otlp/v1/${signal}?sentry_key=k`,
    );
});

it("gives an SDK app no OTLP logs URL", async () => {
  const router = createMemoryRouter(
    [{ path: "/projects/:projectId/apps/:appId", element: <AppLayout /> }],
    { initialEntries: ["/projects/p/apps/a1"] },
  );
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", { name: "app a1" });
  fireEvent.click(screen.getByRole("tab", { name: "OpenTelemetry" }));
  expect(screen.queryByLabelText("Copy OTLP logs URL")).toBeNull();
});
