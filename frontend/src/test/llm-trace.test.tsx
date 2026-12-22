import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: TracePage } = await import("@/routes/projects.$projectId.apps.$appId.traces.$traceId");
const { setSessionTokens } = await import("@/lib/api");

const step = (spanId: string, kind: string) => ({
  traceId: "t1", spanId, parentSpanId: "", kind, name: `${kind} step`, model: "gpt-4o", provider: "openai",
  inputTokens: 100, outputTokens: 20, cachedTokens: 0, reasoningTokens: 0, costUsd: 0.01, latencyMs: 900, status: "ok",
  errorType: "", userId: "u1", sessionId: "", release: "", environment: "", feature: "", source: "",
  finishReason: "stop", flags: {}, startedAt: new Date().toISOString(), scores: [],
  input: kind === "generation" ? JSON.stringify([{ role: "user", content: "hello there" }]) : "",
  output: kind === "generation" ? "general reply" : "",
});
const posted: unknown[] = [];
globalThis.fetch = (async (input: Request | string, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input.url, "http://localhost");
  if (url.pathname.endsWith("/llm/scores") && init?.method === "POST") {
    posted.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 200 });
  }
  return Response.json({ data: [step("s1", "generation"), step("s2", "tool")] });
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  posted.length = 0;
});

function show(canWrite: boolean) {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  render(
    <RouterProvider
      router={createMemoryRouter(
        [
          {
            path: "/projects/:projectId/apps/:appId",
            element: <Outlet context={{ app: { id: "a1", name: "agent", platform: "ai", aiConfig: { contentMode: "full" } }, canWrite }} />,
            children: [{ path: "traces/:traceId", element: <TracePage /> }],
          },
        ],
        { initialEntries: ["/projects/p/apps/a1/traces/t1"] },
      )}
    />,
  );
}

it("opens the details of a call, with a section to rate it on each model call and a way back to the traces", async () => {
  show(true);
  expect(await screen.findByText("generation step")).toBeTruthy();
  expect(screen.getAllByText("Rate this call")).toHaveLength(1);
  expect(screen.getByRole("link", { name: "← Traces" }).getAttribute("href")).toBe("/projects/p/apps/a1/traces");
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "wrong tool" } });
  fireEvent.click(screen.getByLabelText("Bad answer"));
  await waitFor(() => expect(posted).toEqual([{ traceId: "t1", spanId: "s1", name: "review", value: false, comment: "wrong tool" }]));
});

it("shows no rating section to people who cannot write", async () => {
  show(false);
  await screen.findByText("generation step");
  expect(screen.queryByText("Rate this call")).toBeNull();
});

it("shows the input and the output of a call, labelled, and nothing to expand", async () => {
  show(true);
  const input = (await screen.findByText("hello there")).closest("section")!;
  expect(input.textContent).toContain("Input");
  expect(screen.getByText("general reply").closest("section")!.textContent).toContain("Output");
  expect(document.querySelector("details, summary")).toBeNull();
});
