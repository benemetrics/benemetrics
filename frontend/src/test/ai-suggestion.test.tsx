import { afterEach, expect, it, spyOn } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { AiSuggestion } = await import("@/components/ai-suggestion");

afterEach(() => cleanup());

it("hides the card and skips the suggestion lookup when AI is disabled", async () => {
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, "fetch").mockResolvedValue(Response.json({ model: null }));
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(container.textContent).toBe("");
  fetch.mockRestore();
});

it("queues a fix, polls for completion, and renders the output as text", async () => {
  let queued = false;
  let polls = 0;
  const text = "<script>example</script>";
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, "fetch").mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).endsWith("/api/ai")) return Response.json({ model: "model" });
    if (init?.method === "POST") {
      queued = true;
      return new Response(null, { status: 202 });
    }
    if (!queued) return new Response(null, { status: 404 });
    return Response.json({ text: polls++ ? text : null, model: "model", createdAt: "" });
  });
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  fireEvent.click(await screen.findByRole("button", { name: "Suggest a fix" }));
  expect(await screen.findByText("Generating…")).toBeTruthy();
  expect(await screen.findByText(text, {}, { timeout: 3500 })).toBeTruthy();
  expect(container.querySelector("script")).toBeNull();
  fetch.mockRestore();
}, 5000);

it("renders Markdown: bold, lists, inline code and code blocks, never raw HTML or links to scripts", async () => {
  const text = [
    "**Likely cause:**",
    "`cart` is undefined.",
    "",
    "- guard it",
    "- or default it",
    "",
    "```js",
    "cart?.items ?? []",
    "```",
    "",
    "<img src=x onerror=alert(1)> [click](javascript:alert(1))",
    "![pixel](https://evil.test/leak?code=secret) [docs](https://evil.test/page)",
  ].join("\n");
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) =>
    String(url).endsWith("/api/ai") ? Response.json({ model: "model" }) : Response.json({ text, model: "model", createdAt: "" }),
  );
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await screen.findByText("is undefined.", { exact: false });
  expect(container.querySelector("p code")?.textContent).toBe("cart");
  expect(container.querySelector("strong")?.textContent).toBe("Likely cause:");
  expect(container.querySelectorAll("li")).toHaveLength(2);
  expect(container.querySelector("pre code")?.textContent).toContain("cart?.items ?? []");
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("[onerror]")).toBeNull();
  expect(container.querySelector("a")).toBeNull();
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("docs");
  expect(container.innerHTML).not.toContain("evil.test");
  fetch.mockRestore();
});

it("shows the daily limit when the server refuses a generation", async () => {
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, "fetch").mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) =>
    String(url).endsWith("/api/ai") ? Response.json({ model: "model" })
      : new Response(null, { status: init?.method === "POST" ? 429 : 404 }),
  );
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  fireEvent.click(await screen.findByRole("button", { name: "Suggest a fix" }));
  expect(await screen.findByText("Daily limit reached for this app")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(2));
  fetch.mockRestore();
});

it("offers a retry when a pending suggestion disappears", async () => {
  let polls = 0;
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch")
    .mockImplementation(async (url) => {
      if (String(url).endsWith("/api/ai")) return Response.json({ model: "model" });
      return polls++ === 0
        ? Response.json({ text: null, model: null, createdAt: "" })
        : new Response(null, { status: 404 });
    });
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  expect(await screen.findByText("Generating…")).toBeTruthy();
  expect(await screen.findByText("The AI endpoint failed. Try again.", {}, { timeout: 3500 })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Suggest a fix" })).toBeTruthy();
  fetch.mockRestore();
}, 5000);
