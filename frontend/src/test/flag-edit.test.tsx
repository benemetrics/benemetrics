import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen, waitFor, within } =
  await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { default: FlagsPage } = await import("../routes/projects.$projectId.flags");
const { Segments } = await import("../components/segments");

afterEach(cleanup);

it("keeps loaded flags and waits for the server before applying an edit", async () => {
  const flags = Array.from({ length: 51 }, (_, index) => ({
    id: `flag-${index}`,
    key: `flag-${index}`,
    description: "before",
    type: "boolean",
    value: "false",
    variants: [{ key: "treatment", name: "treatment", value: true, weight: 50 }],
    segments: [],
    status: "draft",
    primaryMetric: "conversion",
    projectId: "p",
    updatedAt: "2025-01-01T00:00:00.000Z",
  }));
  let resolveSave: ((response: Response) => void) | undefined;
  let listRequests = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (init?.method === "PATCH")
      return new Promise<Response>((resolve) => {
        resolveSave = resolve;
      });
    if (url.pathname === "/api/projects/p") return Response.json({ id: "p", name: "Project" });
    if (url.pathname.endsWith("/counts")) return Response.json([{ status: "draft", count: 51 }]);
    if (url.pathname.endsWith("/winners")) return Response.json({});
    if (url.pathname.endsWith("/results"))
      return Response.json({ variants: [], recommendation: {} });
    if (url.pathname.endsWith("/segments")) return Response.json([]);
    if (url.pathname.endsWith("/feature-flags")) {
      listRequests++;
      return Response.json(url.searchParams.has("cursor") ? flags.slice(50) : flags.slice(0, 50));
    }
    return Response.json([]);
  }) as typeof fetch;
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: "/projects/:projectId/flags", element: <FlagsPage /> }], {
        initialEntries: ["/projects/p/flags"],
      })}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Load more flags" }));
  fireEvent.click(await screen.findByRole("button", { name: /flag-50/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Edit flag flag-50" }));
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "after" } });
  fireEvent.click(screen.getByRole("button", { name: "Save flag" }));
  expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
  expect(within(screen.getByLabelText("Flag list")).queryByText("flag-50")).toBeTruthy();
  await waitFor(() => expect(resolveSave).toBeDefined());
  resolveSave!(
    Response.json({ ...flags[50], description: "after", updatedAt: "2025-01-02T00:00:00.000Z" }),
  );
  expect(await screen.findByText("after")).toBeTruthy();
  await waitFor(() => expect(screen.getByRole("article", { name: "Flag flag-50" })).toBeTruthy());
  expect(listRequests).toBe(2);
});

it("keeps a newly created group in the editor while the list reloads", async () => {
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "POST")
      return Response.json({
        id: "new-group",
        projectId: "p",
        name: "Beta",
        description: "",
        match: "all",
        rules: [{ attribute: "user.email", operator: "ends_with", value: "example.com" }],
      });
    return Response.json([]);
  }) as typeof fetch;
  render(<Segments projectId="p" segments={[]} onChange={() => {}} onSaved={() => {}} />);
  fireEvent.change(screen.getByLabelText("User group name"), { target: { value: "Beta" } });
  fireEvent.change(screen.getByLabelText("Values 1"), { target: { value: "example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Create group" }));
  expect(await screen.findByRole("form", { name: "Edit user group Beta" })).toBeTruthy();
  expect((screen.getByLabelText("Values 1") as HTMLInputElement).value).toBe("example.com");
});

it("retries loading the selected flag's groups", async () => {
  let groupRequests = 0;
  const flag = {
    id: "f",
    key: "test-flag",
    description: "",
    type: "boolean",
    value: "false",
    variants: [{ key: "treatment", name: "treatment", value: true, weight: 50 }],
    segments: [],
    status: "draft",
    primaryMetric: "conversion",
    projectId: "p",
    updatedAt: "2025-01-01T00:00:00.000Z",
  };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/projects/p") return Response.json({ id: "p", name: "Project" });
    if (url.pathname.endsWith("/counts")) return Response.json([]);
    if (url.pathname.endsWith("/winners")) return Response.json({});
    if (url.pathname.endsWith("/results"))
      return Response.json({ variants: [], recommendation: {} });
    if (url.pathname.endsWith("/f/segments"))
      return ++groupRequests === 1 ? new Response("error", { status: 500 }) : Response.json([]);
    if (url.pathname.endsWith("/segments")) return Response.json([]);
    if (url.pathname.endsWith("/feature-flags")) return Response.json([flag]);
    return Response.json([]);
  }) as typeof fetch;
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: "/projects/:projectId/flags", element: <FlagsPage /> }], {
        initialEntries: ["/projects/p/flags"],
      })}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("article", { name: "Flag test-flag" })).toBeTruthy();
  expect(groupRequests).toBe(2);
});

it("removes a paused flag from the active filter after the save succeeds", async () => {
  const flag = {
    id: "f",
    key: "active-flag",
    description: "",
    type: "boolean",
    value: "false",
    variants: [{ key: "treatment", name: "treatment", value: true, weight: 50 }],
    segments: [],
    status: "active",
    primaryMetric: "conversion",
    projectId: "p",
    updatedAt: "2025-01-01T00:00:00.000Z",
  };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (init?.method === "POST") return Response.json({ ...flag, status: "paused" });
    if (url.pathname === "/api/projects/p") return Response.json({ id: "p", name: "Project" });
    if (url.pathname.endsWith("/counts")) return Response.json([{ status: "active", count: 1 }]);
    if (url.pathname.endsWith("/winners")) return Response.json({});
    if (url.pathname.endsWith("/results"))
      return Response.json({ variants: [], recommendation: {} });
    if (url.pathname.endsWith("/segments")) return Response.json([]);
    // The filtered page is told apart so the test can wait for it.
    if (url.pathname.endsWith("/feature-flags"))
      return Response.json([
        url.searchParams.get("status") === "active"
          ? { ...flag, description: "filtered page" }
          : flag,
      ]);
    return Response.json([]);
  }) as typeof fetch;
  render(
    <RouterProvider
      router={createMemoryRouter([{ path: "/projects/:projectId/flags", element: <FlagsPage /> }], {
        initialEntries: ["/projects/p/flags"],
      })}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "active" }));
  await screen.findByText("filtered page");
  fireEvent.click(await screen.findByRole("button", { name: "Pause active-flag" }));
  await waitFor(() =>
    expect(within(screen.getByLabelText("Flag list")).queryByText("active-flag")).toBeNull(),
  );
  expect(screen.getByText(/0 live · 1 paused/)).toBeTruthy();
});
