import { expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/projects/p" });
const meta = document.createElement("meta");
meta.setAttribute("data-oidc", "");
meta.name = "SENTRY_DSN_FRONTEND";
meta.content = "http://k@h/1";
document.head.append(meta);

const init = mock(() => {});
const tracing = mock((options: object) => ({ name: "tracing", options }));
mock.module("@sentry/react", () => ({
  init,
  reactRouterV7BrowserTracingIntegration: tracing,
}));

it("initialises once with tracing and same-origin API propagation when the DSN tag is present", async () => {
  await import("@/lib/self-tracking");

  expect(init).toHaveBeenCalledTimes(1);
  const options = (init.mock.calls[0] as unknown as [Record<string, unknown>])[0];
  expect(options.dsn).toBe("http://k@h/1");
  expect(options.tracesSampleRate).toBe(1);
  const targets = options.tracePropagationTargets as RegExp[];
  expect(targets.some((target) => target.test("/api/projects"))).toBe(true);
  expect(targets.some((target) => target.test("https://other.test/api/projects"))).toBe(false);
  expect(targets.some((target) => target.test("/assets/main.js"))).toBe(false);
  expect(options.integrations).toHaveLength(1);
});
