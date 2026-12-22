import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { FlagLlmArms } = await import("../components/flag-llm-arms");

afterEach(cleanup);

const serve = (apps: unknown[], arms: unknown[]) => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/projects/p/apps")
      return Response.json(
        (apps as { platform: string }[]).filter((app) => app.platform === url.searchParams.get("platform")),
      );
    if (url.pathname === "/api/apps/ai1/llm/flags/new-prompt/arms") return Response.json({ data: arms });
    if (url.pathname === "/api/apps/ai1/llm/scores/usage" && url.searchParams.get("groupBy") === "arm" && url.searchParams.get("flag") === "new-prompt")
      return Response.json({
        data: (arms as { arm: string }[]).map(({ arm }) => ({ key: arm, name: "review", scores: 4, numeric: 4, mean: 0.5 })),
      });
    return Response.json([]);
  }) as typeof fetch;
};

const arm = (key: string, errors: number) => ({
  arm: key,
  calls: 10,
  traces: 5,
  errors,
  inputTokens: 1000,
  outputTokens: 500,
  costUsd: 0.5,
  p95: 2000,
});

it("shows each arm's LLM results beside a flag, when the project has an ai app", async () => {
  serve([{ id: "ai1", name: "Support bot", platform: "ai" }], [arm("control", 1), arm("v2", 2)]);
  render(<FlagLlmArms projectId="p" flagKey="new-prompt" baseline="control" />);
  expect(await screen.findByText("(baseline)")).toBeTruthy();
  expect(screen.getByText("v2")).toBeTruthy();
  expect(screen.getByText("+100%")).toBeTruthy();
  expect(screen.getByText("review")).toBeTruthy();
});

it("renders nothing for a project without an ai app", async () => {
  serve([{ id: "b1", name: "API", platform: "backend" }], []);
  const { container } = render(<FlagLlmArms projectId="p" flagKey="new-prompt" baseline="control" />);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(container.textContent).toBe("");
});

it("says so when no call carries the flag", async () => {
  serve([{ id: "ai1", name: "Support bot", platform: "ai" }], []);
  render(<FlagLlmArms projectId="p" flagKey="new-prompt" baseline="control" />);
  expect(await screen.findByText(/No model calls carry this flag/)).toBeTruthy();
});
