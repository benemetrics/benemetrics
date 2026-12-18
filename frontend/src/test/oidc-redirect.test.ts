import { expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/projects" });
for (const [name, content] of [
  ["OIDC_CLIENT_ID", "benemetrics"],
  ["OIDC_METADATA", "{}"],
]) {
  const meta = document.createElement("meta");
  meta.setAttribute("data-oidc", "");
  meta.name = name!;
  meta.content = content!;
  document.head.append(meta);
}

mock.module("openid-client", () => ({
  None: () => undefined,
  allowInsecureRequests: () => {},
  Configuration: class {},
}));

const { bootstrapOidc } = await import("@/lib/oidc");

it("answers null when the page leaves for the provider, so nothing renders", async () => {
  window.signIn = async () => true;
  expect(await bootstrapOidc()).toBeNull();
});

it("answers undefined when the provider is not left for, so the page renders instead of looping", async () => {
  window.signIn = async () => false;
  expect(await bootstrapOidc()).toBeUndefined();
});
