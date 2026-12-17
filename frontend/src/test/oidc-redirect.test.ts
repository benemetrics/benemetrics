import { expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/projects" });
for (const [name, content] of [
  ["OIDC_ISSUER", "https://idp.test/realms/r"],
  ["OIDC_CLIENT_ID", "benemetrics"],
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
  discovery: async () => ({}),
  randomPKCECodeVerifier: () => "v",
  calculatePKCECodeChallenge: async () => "c",
  randomState: () => "s",
  buildAuthorizationUrl: () => new URL("https://idp.test/auth"),
}));

const { bootstrapOidc } = await import("@/lib/oidc");

it("answers null when the page leaves for the provider, so nothing renders", async () => {
  expect(await bootstrapOidc()).toBeNull();
  expect(sessionStorage.getItem("benemetrics.oidc.returnTo")).toBe("/projects");
});

it("answers undefined after a provider error, so the page renders instead of looping", async () => {
  window.history.replaceState(null, "", "/?auth_error=1");
  expect(await bootstrapOidc()).toBeUndefined();
});
