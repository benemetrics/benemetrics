import { expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/auth/callback?code=c&state=s" });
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

const idToken = `h.${btoa(JSON.stringify({ name: "Admin" }))}.s`;
mock.module("openid-client", () => ({
  None: () => undefined,
  allowInsecureRequests: () => {},
  discovery: async () => ({}),
  authorizationCodeGrant: async () => ({ id_token: idToken, expiresIn: () => 3600 }),
}));

const { bootstrapOidc } = await import("@/lib/oidc");

it("leaves the callback URL for the caller to replace once the page has hydrated", async () => {
  sessionStorage.setItem("benemetrics.oidc.state", "s");
  sessionStorage.setItem("benemetrics.oidc.verifier", "v");
  sessionStorage.setItem("benemetrics.oidc.returnTo", "/overview?tab=1");

  const destination = await bootstrapOidc();

  expect(destination).toBe("/overview?tab=1");
  expect(window.location.pathname).toBe("/auth/callback");
  expect(sessionStorage.getItem("benemetrics.credential")).toBe(idToken);
});

it("sends a callback that fails to the login page with the error flag, again leaving the URL", async () => {
  sessionStorage.setItem("benemetrics.oidc.state", "s");
  sessionStorage.setItem("benemetrics.oidc.verifier", "v");
  sessionStorage.setItem("benemetrics.oidc.returnTo", "/overview");
  window.history.replaceState(null, "", "/auth/callback?error=access_denied");

  const destination = await bootstrapOidc();

  expect(destination).toBe("/?auth_error=1");
  expect(window.location.pathname).toBe("/auth/callback");
});
