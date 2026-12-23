import { afterEach, expect, it, spyOn } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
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
  expect(await screen.findByText("Thinking…")).toBeTruthy();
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
  expect(await screen.findByText("Thinking…")).toBeTruthy();
  expect(await screen.findByText("The last attempt failed: The AI endpoint answered 502: Provider returned error. Retrying…")).toBeTruthy();
  fetch.mockRestore();
});

it("shows the reason when generation gives up, offers Try again, and stops polling", async () => {
  const fetch = respond([
    { text: null, error: null, failed: false },
    { text: null, error: "The AI endpoint ran out of tokens before answering", failed: true },
  ]);
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  expect(await screen.findByText("Thinking…")).toBeTruthy();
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

const repo = { repoUrl: "https://github.com/acme/shop", repoBranch: "develop" };
const noRepo = { repoUrl: null, repoBranch: null };

const withAi = (suggestion: object) =>
  spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/api/ai")) return Response.json({ model: "model" });
    return Response.json({ text: "Use a guard.", model: "model", createdAt: "", ...suggestion });
  });

it("labels a branch link as possibly differing from the failing revision, and falls back to main", async () => {
  const refs = [{ path: "src/cart.ts", from: 3, to: 9 }];
  const fetch = withAi({ text: fix, refs, commit: null });
  const first = render(<AiSuggestion appId="app" issueId="issue" canWrite repo={repo} />);
  const link = await screen.findByRole("link", { name: "View src/cart.ts on GitHub" });
  expect(link.getAttribute("href")).toBe("https://github.com/acme/shop/blob/develop/src/cart.ts#L3-L9");
  expect(screen.getByText("on develop, may differ from the failing revision")).toBeTruthy();
  first.unmount();
  render(<AiSuggestion appId="app" issueId="issue" canWrite repo={{ repoUrl: repo.repoUrl, repoBranch: null }} />);
  expect((await screen.findByRole("link", { name: "View src/cart.ts on GitHub" })).getAttribute("href")).toContain("/blob/main/src/cart.ts");
  fetch.mockRestore();
});

it("has no Code referenced list, with or without refs, and makes no request for the repository", async () => {
  let fetch = withAi({ refs: null, commit: null });
  const first = render(<AiSuggestion appId="app" issueId="issue" canWrite repo={repo} />);
  await screen.findByText("Use a guard.");
  expect(screen.queryByText("Code referenced")).toBeNull();
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/ai-settings"))).toBe(false);
  fetch.mockRestore();
  first.unmount();
  fetch = withAi({ refs: [{ path: "a.ts", from: 1, to: 2 }], commit: null });
  render(<AiSuggestion appId="app" issueId="issue" canWrite repo={repo} />);
  await screen.findByText("Use a guard.");
  expect(screen.queryByText("Code referenced")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/ai-settings"))).toBe(false);
  fetch.mockRestore();
});

it("still renders no model-written link or image", async () => {
  const fetch = withAi({ text: "![x](https://evil.test/a.png) [y](https://evil.test)", refs: [{ path: "a.ts", from: 1, to: 2 }], commit: null });
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await screen.findByText("y", { exact: false });
  expect(container.querySelector("img")).toBeNull();
  expect(container.innerHTML).not.toContain("evil.test");
  expect(container.querySelectorAll("a")).toHaveLength(0);
  fetch.mockRestore();
});

const fix = [
  "**How to fix**",
  "```diff",
  "--- a/src/cart.ts",
  "+++ b/src/cart.ts",
  "@@ -3,3 +3,3 @@",
  "   const total = 0;",
  "-  old(total);",
  "+  next(total);",
  "   return total;",
  "```",
].join("\n");

it("renders a diff block as a diff: file header, line numbers, and added and removed lines", async () => {
  const fetch = withAi({ text: fix, refs: null, commit: null });
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await screen.findByText("src/cart.ts");
  expect([...container.querySelectorAll("[data-diff=add]")].map((row) => row.textContent)).toEqual(["4+  next(total);"]);
  expect([...container.querySelectorAll("[data-diff=del]")].map((row) => row.textContent)).toEqual(["4-  old(total);"]);
  expect(container.querySelectorAll("[data-diff=ctx]")).toHaveLength(2);
  expect(container.querySelector("pre code")).toBeNull();
  fetch.mockRestore();
});

it("sizes the diff's rows to the widest line, so a horizontal scroll keeps their background", async () => {
  const fetch = withAi({ text: fix, refs: null, commit: null });
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await screen.findByText("src/cart.ts");
  const scroller = container.querySelector("[data-diff]")!.parentElement!.parentElement!;
  expect(scroller.className).toContain("overflow-x-auto");
  expect(container.querySelector("[data-diff]")!.parentElement!.className).toContain("w-max min-w-full");
  fetch.mockRestore();
});

it("links the diff's file to GitHub through the stored ref, never through anything the model wrote", async () => {
  const fetch = withAi({ text: fix + "\n[evil](https://evil.test)", refs: [{ path: "webpack://shop/./src/cart.ts", from: 3, to: 9 }], commit: "0123abc" });
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite repo={repo} />);
  const link = await screen.findByRole("link", { name: "View src/cart.ts on GitHub" });
  expect(link.getAttribute("href")).toBe("https://github.com/acme/shop/blob/0123abc/src/cart.ts#L3-L9");
  expect(container.innerHTML).not.toContain("evil.test");
  fetch.mockRestore();
});

it("shows the diff without a link when its file is not one that was sent, or the app has no repo", async () => {
  const other = fix.replaceAll("src/cart.ts", "src/other.ts");
  let fetch = withAi({ text: other, refs: [{ path: "src/cart.ts", from: 3, to: 9 }], commit: null });
  const first = render(<AiSuggestion appId="app" issueId="issue" canWrite repo={repo} />);
  await screen.findByText("src/other.ts");
  expect(screen.queryByRole("link", { name: /View/ })).toBeNull();
  fetch.mockRestore();
  first.unmount();
  fetch = withAi({ text: fix, refs: [{ path: "src/cart.ts", from: 3, to: 9 }], commit: null });
  render(<AiSuggestion appId="app" issueId="issue" canWrite repo={noRepo} />);
  await screen.findByText("src/cart.ts", { selector: "span" });
  expect(screen.queryByRole("link", { name: /View/ })).toBeNull();
  fetch.mockRestore();
});

it("styles a diff that has only +/- lines and no headers", async () => {
  const fetch = withAi({ text: "```diff\n-a\n+b\n```", refs: null, commit: null });
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await waitFor(() => expect(container.querySelectorAll("[data-diff=add]")).toHaveLength(1));
  expect(container.querySelectorAll("[data-diff=del]")).toHaveLength(1);
  fetch.mockRestore();
});

const streaming = (lines: object[], suggestion: object = { text: null, failed: false, error: null }) =>
  spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith("/api/ai")) return Response.json({ model: "model" });
    if (path.includes("/suggestion/stream"))
      return new Response([{ receivedAt: "2026-12-20T10:00:00.000Z" }, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(""));
    return Response.json({ model: null, refs: null, commit: null, createdAt: new Date().toISOString(), ...suggestion });
  });
const piece = (offset: number, text: string, attempt = 1) => ({
  receivedAt: new Date().toISOString(), generationId: "g", attempt, offset, text,
});

it("shows the answer as it streams in, applying a repeated line once", async () => {
  const fetch = streaming([piece(0, "Use a "), piece(0, "Use a "), piece(6, "**guard**.")]);
  const { container } = render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await waitFor(() => expect(container.querySelector("strong")?.textContent).toBe("guard"));
  expect(container.textContent).toContain("Use a guard.");
  expect(screen.getByText("Generating…")).toBeTruthy();
  expect(screen.queryByText("Thinking…")).toBeNull();
  fetch.mockRestore();
});

it("starts over when a new attempt streams from the beginning", async () => {
  const fetch = streaming([piece(0, "stale answer"), piece(0, "fresh answer", 2)]);
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  expect(await screen.findByText("fresh answer")).toBeTruthy();
  expect(screen.queryByText("stale answer", { exact: false })).toBeNull();
  fetch.mockRestore();
});

it("does not open the stream once the suggestion is final", async () => {
  const fetch = streaming([piece(0, "x")], { text: "Final answer.", failed: false, error: null });
  render(<AiSuggestion appId="app" issueId="issue" canWrite />);
  await screen.findByText("Final answer.");
  expect(fetch.mock.calls.some(([url]) => String(url).includes("/suggestion/stream"))).toBe(false);
  fetch.mockRestore();
});

const generationId = "0197d2a4-5b1e-7c3a-8f21-9a6b3c4d5e6f";

const withRouter = async (isAdmin: boolean) => {
  const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
  const router = createMemoryRouter([{ path: "/", element: <AiSuggestion appId="app" issueId="issue" canWrite isAdmin={isAdmin} /> }]);
  return render(<RouterProvider router={router} />);
};

it("links an admin to the call the suggestion made, in the AI app that tracks them", async () => {
  const paths: string[] = [];
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    paths.push(String(url));
    if (String(url).endsWith("/api/ai")) return Response.json({ model: "model" });
    if (String(url).endsWith("/api/settings/ai/tracking")) return Response.json({ projectId: "p1", appId: "a1" });
    return Response.json({ text: "add a check", model: "model", createdAt: "", generationId });
  });
  await withRouter(true);
  const link = await screen.findByRole("link", { name: "View call" });
  expect(link.getAttribute("href")).toBe("/projects/p1/apps/a1/traces/0197d2a45b1e7c3a8f219a6b3c4d5e6f");
  fetch.mockRestore();
});

it("shows no call link, and never asks where calls are tracked, to a member", async () => {
  const paths: string[] = [];
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    paths.push(String(url));
    if (String(url).endsWith("/api/ai")) return Response.json({ model: "model" });
    return Response.json({ text: "add a check", model: "model", createdAt: "", generationId });
  });
  await withRouter(false);
  await screen.findByText("add a check");
  expect(screen.queryByRole("link", { name: "View call" })).toBeNull();
  expect(paths.some((path) => path.includes("/tracking"))).toBe(false);
  fetch.mockRestore();
});

it("shows no call link to an admin when no AI app tracks the calls", async () => {
  const fetch = spyOn(globalThis as { fetch: (url: RequestInfo | URL) => Promise<Response> }, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/api/ai")) return Response.json({ model: "model" });
    if (String(url).endsWith("/api/settings/ai/tracking")) return new Response(null, { status: 404 });
    return Response.json({ text: "add a check", model: "model", createdAt: "", generationId });
  });
  await withRouter(true);
  await screen.findByText("add a check");
  await Bun.sleep(50);
  expect(screen.queryByRole("link", { name: "View call" })).toBeNull();
  fetch.mockRestore();
});
