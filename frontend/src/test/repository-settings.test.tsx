import { afterEach, expect, it, spyOn } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
const { RepositorySettings } = await import("@/components/repository-settings");

afterEach(cleanup);

const app = { id: "a1", repoUrl: null as string | null, repoBranch: null as string | null };
const mockFetch = (handler: (path: string, init?: RequestInit) => Response) =>
  spyOn(globalThis as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, "fetch")
    .mockImplementation(async (url, init) => handler(String(url), init));

it("shows the app's repository, validates it, and saves the URL and branch alone", async () => {
  const writes: unknown[] = [];
  const saved: object[] = [];
  const fetch = mockFetch((path, init) => {
    const body = JSON.parse(String(init?.body));
    writes.push({ method: init?.method, path, body });
    return Response.json(body);
  });
  render(
    <RepositorySettings
      app={{ ...app, repoUrl: "https://github.com/acme/shop", repoBranch: "main" }}
      canWrite
      onSaved={(patch) => saved.push(patch)}
    />,
  );
  const url = screen.getByLabelText<HTMLInputElement>("Repository URL");
  const branch = screen.getByLabelText<HTMLInputElement>("Branch");
  expect(url.value).toBe("https://github.com/acme/shop");
  expect(branch.value).toBe("main");

  fireEvent.change(url, { target: { value: "https://github.com/o/r/tree/main" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(writes).toEqual([]);

  fireEvent.change(url, { target: { value: " https://github.com/acme/api " } });
  fireEvent.change(branch, { target: { value: "develop" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toEqual([
    { method: "PUT", path: "/api/apps/a1/repository", body: { repoUrl: "https://github.com/acme/api", repoBranch: "develop" } },
  ]));
  await waitFor(() => expect(saved).toEqual([{ repoUrl: "https://github.com/acme/api", repoBranch: "develop" }]));

  fireEvent.change(url, { target: { value: "" } });
  fireEvent.change(branch, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes.at(-1)).toMatchObject({ body: { repoUrl: null, repoBranch: null } }));
  fetch.mockRestore();
});

it("disables the inputs and hides Save for a reader", () => {
  render(<RepositorySettings app={app} canWrite={false} onSaved={() => undefined} />);
  expect(screen.getByLabelText("Repository URL").closest("fieldset")?.disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});
