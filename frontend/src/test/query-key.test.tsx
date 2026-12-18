import { afterEach, beforeEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { QueryKeyPanel } = await import("@/components/query-key");

let stored: { tokenPrefix: string; lastUsedAt: string | null } | null;
const calls: string[] = [];

beforeEach(() => {
  stored = null;
  calls.length = 0;
});

globalThis.fetch = (async (path: string, init?: RequestInit) => {
  const call = `${init?.method ?? "GET"} ${path}`;
  calls.push(call);
  if (call === "GET /api/apps/a1/query-key") {
    return stored ? Response.json(stored) : Response.json({ error: "Not found" }, { status: 404 });
  }
  if (call === "POST /api/apps/a1/query-key/rotate") {
    stored = { tokenPrefix: "bmq_1234", lastUsedAt: null };
    return Response.json({ ...stored, token: "bmq_1234secret" });
  }
  if (call === "DELETE /api/apps/a1/query-key") {
    stored = null;
    return new Response(null);
  }
  throw new Error(`unexpected ${call}`);
}) as typeof fetch;

afterEach(cleanup);

it("creates a key, reveals it once and shows its prefix", async () => {
  render(<QueryKeyPanel appId="a1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Create key" }));

  expect(await screen.findByText("bmq_1234secret")).toBeTruthy();
  expect(await screen.findByText("bmq_1234…")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByText("bmq_1234secret")).toBeNull();
  expect(await screen.findByText("bmq_1234…")).toBeTruthy();
});

it("shows the prefix of an existing key and rotates it after a confirmation", async () => {
  stored = { tokenPrefix: "bmq_aaaa", lastUsedAt: null };
  render(<QueryKeyPanel appId="a1" />);
  await screen.findByText("bmq_aaaa…");

  fireEvent.click(screen.getByLabelText("Rotate API key"));
  expect(calls).not.toContain("POST /api/apps/a1/query-key/rotate");
  fireEvent.click(await screen.findByRole("button", { name: "Rotate key" }));

  expect(await screen.findByText("bmq_1234secret")).toBeTruthy();
  expect(await screen.findByText("bmq_1234…")).toBeTruthy();
});

it("revokes the key after a confirmation", async () => {
  stored = { tokenPrefix: "bmq_aaaa", lastUsedAt: null };
  render(<QueryKeyPanel appId="a1" />);
  await screen.findByText("bmq_aaaa…");

  fireEvent.click(screen.getByLabelText("Revoke API key"));
  expect(calls).not.toContain("DELETE /api/apps/a1/query-key");
  fireEvent.click(await screen.findByRole("button", { name: "Revoke key" }));

  expect(await screen.findByRole("button", { name: "Create key" })).toBeTruthy();
  expect(screen.queryByText("bmq_aaaa…")).toBeNull();
});

it("shows no example request, the tab documents the routes", async () => {
  stored = { tokenPrefix: "bmq_aaaa", lastUsedAt: null };
  render(<QueryKeyPanel appId="a1" />);
  await screen.findByText("bmq_aaaa…");

  expect(screen.queryByTestId("api-key-example")).toBeNull();
  expect(screen.queryByText("Example")).toBeNull();
});
