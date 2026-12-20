import { afterEach, beforeEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { SourceMapTokenPanel } = await import("@/components/source-map-token");

let stored: { tokenPrefix: string; lastUsedAt: string | null } | null;
const calls: string[] = [];

beforeEach(() => {
  stored = null;
  calls.length = 0;
});

globalThis.fetch = (async (path: string, init?: RequestInit) => {
  const call = `${init?.method ?? "GET"} ${path}`;
  calls.push(call);
  if (call === "GET /api/apps/a1/source-map-token") {
    return stored ? Response.json(stored) : Response.json({ error: "Not found" }, { status: 404 });
  }
  if (call === "POST /api/apps/a1/source-map-token/rotate") {
    stored = { tokenPrefix: "smt_1234", lastUsedAt: null };
    return Response.json({ ...stored, token: "smt_1234secret" });
  }
  throw new Error(`unexpected ${call}`);
}) as typeof fetch;

afterEach(cleanup);

it("offers to create a token when there is none, reveals it once and then shows its prefix", async () => {
  render(<SourceMapTokenPanel appId="a1" />);
  expect(await screen.findByText("No token yet")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create token" }));

  expect(await screen.findByText("smt_1234secret")).toBeTruthy();
  expect(await screen.findByText("smt_1234…")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByText("smt_1234secret")).toBeNull();
  expect(screen.getByText("smt_1234…")).toBeTruthy();
});

it("rotates an existing token only after a confirmation", async () => {
  stored = { tokenPrefix: "smt_aaaa", lastUsedAt: null };
  render(<SourceMapTokenPanel appId="a1" />);
  await screen.findByText("smt_aaaa…");

  fireEvent.click(screen.getByLabelText("Rotate source map token"));
  expect(calls).not.toContain("POST /api/apps/a1/source-map-token/rotate");
  fireEvent.click(await screen.findByRole("button", { name: "Rotate token" }));

  expect(await screen.findByText("smt_1234secret")).toBeTruthy();
  expect(await screen.findByText("smt_1234…")).toBeTruthy();
});

it("says what the token is for", async () => {
  render(<SourceMapTokenPanel appId="a1" />);
  expect(await screen.findByText("Source map token")).toBeTruthy();
  expect(screen.getByText("Used by build scripts to upload source maps.")).toBeTruthy();
});
