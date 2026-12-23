import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor, within,
} = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: SettingsPage } = await import("@/routes/projects.$projectId.apps.$appId.settings");
const { setSessionTokens } = await import("@/lib/api");

setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: ["admin"] }))}.s` });
globalThis.fetch = (async () =>
  Response.json({ tokenPrefix: "smt_1234", lastUsedAt: null })) as unknown as typeof fetch;

afterEach(cleanup);

const open = (platform: string, canWrite = true, aiConfig?: unknown) => {
  const app = { id: "a1", name: "web", platform, aiConfig, repoUrl: "https://github.com/acme/shop", repoBranch: "main" };
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <Outlet context={{ app, updateApp: () => undefined, canWrite, crashFree: null }} />,
        children: [{ index: true, element: <SettingsPage /> }],
      },
    ],
    { initialEntries: ["/"] },
  );
  render(<RouterProvider router={router} />);
};

it("shows the repository and the source map token of a frontend app", async () => {
  open("frontend");
  expect((await screen.findByLabelText<HTMLInputElement>("Repository URL")).value).toBe("https://github.com/acme/shop");
  expect(screen.getByLabelText<HTMLInputElement>("Branch").value).toBe("main");
  expect(await screen.findByText("Source map token")).toBeTruthy();
  expect(await screen.findByText("smt_1234…")).toBeTruthy();
});

it("shows only the repository for a service app, which uploads no source maps", async () => {
  open("service");
  await screen.findByLabelText("Repository URL");
  expect(screen.queryByText("Source map token")).toBeNull();
});

it("lets an admin save the repository even without write access to the project", async () => {
  open("frontend", false);
  const url = await screen.findByLabelText("Repository URL");
  expect(url.closest("fieldset")?.disabled).toBe(false);
  expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
});

it("shows the prompt content settings, and no price table, only for an ai app", async () => {
  open("ai");
  expect(await screen.findByText("Prompt content")).toBeTruthy();
  expect(screen.queryByText(/Prices/)).toBeNull();
  expect(screen.queryByText("Source map token")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add a model" })).toBeNull();
  cleanup();
  open("frontend");
  await screen.findByLabelText("Repository URL");
  expect(screen.queryByText("Prompt content")).toBeNull();
});

it("saves the content mode and the redactions of an ai app", async () => {
  const requests: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: Request | string, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, method: request.method, body: request.method === "PUT" ? await request.json() : null });
    return Response.json({ dailyLimit: null, autoMinRate: null, sendSource: true });
  }) as unknown as typeof fetch;
  open("ai", true, { contentMode: "off", redactions: [] });
  fireEvent.click(await screen.findByLabelText(/Full/));
  const card = (await screen.findByRole("heading", { name: "AI" })).closest("section")!;
  await within(card).findByLabelText("Suggestions per UTC day");
  fireEvent.click(within(card).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(requests.filter((request) => request.method === "PUT")).toHaveLength(2));
  const put = requests.find((request) => request.url.includes("/ai-config"))!;
  expect(put.url).toContain("/api/apps/a1/ai-config");
  expect(put.body).toEqual({
    contentMode: "full",
    redactions: [],
  });
});

it("holds the app's AI settings in one card: the suggestions for every platform, and for an ai app its prompt content too", async () => {
  for (const platform of ["frontend", "service"]) {
    open(platform);
    expect(await screen.findByRole("heading", { name: "AI" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Suggestions" })).toBeTruthy();
    expect(screen.queryByText("Prompt content")).toBeNull();
    cleanup();
  }
  open("ai");
  const card = (await screen.findByRole("heading", { name: "AI" })).closest("section")!;
  expect(card.contains(await screen.findByRole("heading", { name: "Suggestions" }))).toBe(true);
  expect(card.contains(await screen.findByText("Prompt content"))).toBe(true);
  expect(await within(card).findAllByRole("button", { name: "Save" })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Save LLM settings" })).toBeNull();
});
