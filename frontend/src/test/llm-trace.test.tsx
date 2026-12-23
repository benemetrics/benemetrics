import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: TracePage } = await import("@/routes/projects.$projectId.apps.$appId.traces.$traceId");
const { setSessionTokens } = await import("@/lib/api");

let scores: unknown[] = [];
let spans = 2;
let sameId = false;
const step = (spanId: string, kind: string) => ({
  traceId: "t1", spanId, parentSpanId: "", kind, name: `${kind} step`, model: "gpt-4o", provider: "openai",
  inputTokens: 100, outputTokens: 20, cachedTokens: 0, reasoningTokens: 0, costUsd: 0.01, latencyMs: 900, status: "ok",
  errorType: "", userId: "u1", sessionId: "", release: "", environment: "", feature: "", source: "",
  finishReason: "stop", flags: {}, startedAt: new Date().toISOString(),
  input: kind === "generation" ? JSON.stringify([{ role: "user", content: "hello there" }]) : "",
  output: kind === "generation" ? "general reply" : "",
});
const posted: unknown[] = [];
const scoreRequests: URL[] = [];
globalThis.fetch = (async (input: Request | string, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input.url, "http://localhost");
  if (url.pathname.endsWith("/llm/scores") && init?.method === "POST") {
    posted.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 200 });
  }
  if (url.pathname.endsWith("/llm/scores")) {
    scoreRequests.push(url);
    return Response.json({ data: scores.map((score) => ({ traceId: "t1", spanId: "s1", ...(score as object) })), nextCursor: null });
  }
  return Response.json({ data: Array.from({ length: spans }, (_, i) => ({ ...step(sameId ? "s1" : `s${i + 1}`, sameId || i % 2 === 0 ? "generation" : "tool"), startedAt: new Date(Date.now() + i * 1000).toISOString() })) });
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  posted.length = 0;
  scoreRequests.length = 0;
  scores = [];
  spans = 2;
  sameId = false;
});

const human = (value: number, comment = "") => [
  { name: "review", source: "human", value, label: value ? "true" : "false", comment },
];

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
  fireEvent.click(screen.getByLabelText("Bad answer"));
  await waitFor(() => expect(posted).toEqual([{ traceId: "t1", spanId: "s1", name: "review", value: false }]));
});

it("says when a trace has more spans than the 200 it shows, and not otherwise", async () => {
  show(true);
  await screen.findByText("Rate this call");
  expect(screen.queryByText(/first 200 spans/)).toBeNull();
  cleanup();
  spans = 200;
  show(true);
  expect(await screen.findByText(/Showing the first 200 spans of this trace/)).toBeTruthy();
});

it("lists two stored rows with the same span id without a duplicate key", async () => {
  sameId = true;
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    show(true);
    await waitFor(() => expect(screen.getAllByText("generation step")).toHaveLength(2));
    expect(errors.filter((args) => String(args).includes("same key"))).toEqual([]);
  } finally {
    console.error = original;
  }
});

it("reads the scores of the trace from their own route, by trace id", async () => {
  scores = human(1, "clear");
  show(true);
  await screen.findByText("Rate this call");
  await waitFor(() => expect(screen.getByRole("button", { name: "Good answer" }).getAttribute("aria-pressed")).toBe("true"));
  expect(scoreRequests).toHaveLength(1);
  expect(scoreRequests[0]!.searchParams.getAll("traceIds").join(",").split(",")).toEqual(["t1"]);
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

it("lights the icon of the saved rating, and puts the saved comment in the input", async () => {
  scores = human(1, "clear and short");
  show(true);
  await screen.findByText("generation step");
  expect(screen.getByLabelText("Good answer").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByLabelText("Bad answer").getAttribute("aria-pressed")).toBe("false");
  expect((screen.getByLabelText("Comment") as HTMLInputElement).value).toBe("clear and short");
  expect(screen.queryByLabelText("Save comment")).toBeNull();
});

it("lights the other icon when the rating changes, keeping the saved comment and not the one being typed", async () => {
  scores = human(1, "clear and short");
  show(true);
  await screen.findByText("generation step");
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "still typing" } });
  fireEvent.click(screen.getByLabelText("Bad answer"));
  await waitFor(() =>
    expect(posted).toEqual([{ traceId: "t1", spanId: "s1", name: "review", value: false, comment: "clear and short" }]),
  );
  expect(screen.getByLabelText("Bad answer").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByLabelText("Good answer").getAttribute("aria-pressed")).toBe("false");
  expect((screen.getByLabelText("Comment") as HTMLInputElement).value).toBe("still typing");
});

it("shows a save icon in the input once the comment is edited, and saves only the comment with the current rating", async () => {
  scores = human(0);
  show(true);
  await screen.findByText("generation step");
  expect(screen.queryByLabelText("Save comment")).toBeNull();
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "wrong tool" } });
  fireEvent.click(screen.getByLabelText("Save comment"));
  await waitFor(() =>
    expect(posted).toEqual([{ traceId: "t1", spanId: "s1", name: "review", value: false, comment: "wrong tool" }]),
  );
  await waitFor(() => expect(screen.queryByLabelText("Save comment")).toBeNull());
  expect(screen.getByLabelText("Bad answer").getAttribute("aria-pressed")).toBe("true");
});

it("cannot save a comment before the call has a rating", async () => {
  show(true);
  await screen.findByText("generation step");
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "no rating yet" } });
  const save = screen.getByLabelText("Save comment") as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(save.title).toBe("Rate the call first");
  fireEvent.click(save);
  expect(posted).toHaveLength(0);
});
