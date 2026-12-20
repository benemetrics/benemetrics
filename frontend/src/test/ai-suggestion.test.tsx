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

const respond = (rows: object[]) => {
  let polls = 0;
  return spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) =>
    String(url).endsWith("/api/ai")
      ? Response.json({ model: "model" })
      : Response.json({ model: null, refs: null, commit: null, createdAt: new Date().toISOString(), ...rows[Math.min(polls++, rows.length - 1)] }),
  );
};

it("tells the user why an attempt failed while the job retries", async () => {
  const fetch = respond([{ text: null, error: "The AI endpoint answered 502: Provider returned error", failed: false }]);
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  expect(await screen.findByText("Generating…")).toBeTruthy();
  expect(await screen.findByText("The last attempt failed: The AI endpoint answered 502: Provider returned error. Retrying…")).toBeTruthy();
  fetch.mockRestore();
});

it("shows the reason when generation gives up, offers Try again, and stops polling", async () => {
  const fetch = respond([
    { text: null, error: null, failed: false },
    { text: null, error: "The AI endpoint ran out of tokens before answering", failed: true },
  ]);
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  expect(await screen.findByText("Generating…")).toBeTruthy();
  expect(await screen.findByText("Could not generate a suggestion: The AI endpoint ran out of tokens before answering", {}, { timeout: 3500 })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  const calls = fetch.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(fetch.mock.calls.length).toBe(calls);
  fetch.mockRestore();
}, 8000);

it("shows a generic failure when no reason was recorded, and no button for a reader", async () => {
  const fetch = respond([{ text: null, error: null, failed: true }]);
  render(<AiSuggestion appId="app" issueId="issue" canWrite={false} />);
  expect(await screen.findByText("Could not generate a suggestion.")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  fetch.mockRestore();
});

it("says so when a pending suggestion takes longer than five minutes", async () => {
  const old = new Date(Date.now() - 6 * 60_000).toISOString();
  const fetch = respond([{ text: null, error: null, failed: false, createdAt: old }]);
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  expect(await screen.findByText("This is taking longer than expected. The AI worker may be unavailable.")).toBeTruthy();
  fetch.mockRestore();
});

const withAi = (suggestion: object, settings: object | Response = { dailyLimit: null, autoMinRate: null, repoUrl: "https://github.com/acme/shop", repoBranch: "develop", sendSource: true }) =>
  spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/api/ai")) return Response.json({ model: "model" });
    if (String(url).endsWith("/ai-settings")) return settings instanceof Response ? settings : Response.json(settings);
    return Response.json({ text: "Use a guard.", model: "model", createdAt: "", ...suggestion });
  });

it("lists referenced files as links, using the commit when present", async () => {
  const fetch = withAi({ refs: [{ path: "webpack://shop/./src/cart.ts", from: 3, to: 9 }], commit: "0123abc" });
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  const link = await screen.findByRole("link", { name: "src/cart.ts:3-9" });
  expect(link.getAttribute("href")).toBe("https://github.com/acme/shop/blob/0123abc/src/cart.ts#L3-L9");
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(screen.queryByText(/may differ from the failing revision/)).toBeNull();
  fetch.mockRestore();
});

it("labels a branch link as possibly differing from the failing revision", async () => {
  const fetch = withAi({ refs: [{ path: "src/cart.ts", from: 3, to: 9 }], commit: null });
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  const link = await screen.findByRole("link", { name: "src/cart.ts:3-9" });
  expect(link.getAttribute("href")).toBe("https://github.com/acme/shop/blob/develop/src/cart.ts#L3-L9");
  expect(screen.getByText("on develop, may differ from the failing revision")).toBeTruthy();
  fetch.mockRestore();
});

it("falls back to main when the app has a repo but no branch", async () => {
  const fetch = withAi({ refs: [{ path: "a.ts", from: 1, to: 2 }], commit: null }, { dailyLimit: null, autoMinRate: null, repoUrl: "https://github.com/acme/shop", repoBranch: null, sendSource: true });
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  expect((await screen.findByRole("link", { name: "a.ts:1-2" })).getAttribute("href")).toContain("/blob/main/a.ts");
  fetch.mockRestore();
});

it("shows plain text items without a repo URL, and for a path that climbs out", async () => {
  const fetch = withAi({ refs: [{ path: "src/cart.ts", from: 3, to: 9 }, { path: "../x.ts", from: 1, to: 2 }], commit: null }, { dailyLimit: null, autoMinRate: null, repoUrl: null, repoBranch: null, sendSource: true });
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await screen.findByText("src/cart.ts:3-9");
  expect(screen.getByText("../x.ts:1-2")).toBeTruthy();
  expect(container.querySelector("a")).toBeNull();
  fetch.mockRestore();
});

it("shows nothing when there are no refs and does not read the app settings", async () => {
  const fetch = withAi({ refs: null, commit: null });
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await screen.findByText("Use a guard.");
  expect(screen.queryByText("Code referenced")).toBeNull();
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/ai-settings"))).toBe(false);
  fetch.mockRestore();
});

it("still renders no model-written link or image next to the references", async () => {
  const fetch = withAi({ text: "![x](https://evil.test/a.png) [y](https://evil.test)", refs: [{ path: "a.ts", from: 1, to: 2 }], commit: null });
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await screen.findByRole("link", { name: "a.ts:1-2" });
  expect(container.querySelector("img")).toBeNull();
  expect(container.innerHTML).not.toContain("evil.test");
  expect(container.querySelectorAll("a")).toHaveLength(1);
  fetch.mockRestore();
});
