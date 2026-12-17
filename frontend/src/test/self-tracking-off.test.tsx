import { expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/projects/p" });

const init = mock(() => {});
mock.module("@sentry/react", () => ({ init }));

it("never initialises the SDK without the DSN tag", async () => {
  await import("@/lib/self-tracking");

  expect(init).not.toHaveBeenCalled();
});
