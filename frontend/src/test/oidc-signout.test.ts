import { expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/projects/p" });
const metadata = {
  issuer: "https://idp.test/realms/r",
  authorization_endpoint: "https://idp.test/realms/r/auth",
  token_endpoint: "https://idp.test/realms/r/token",
  end_session_endpoint: "https://idp.test/realms/r/logout",
  jwks_uri: "https://idp.test/realms/r/certs",
};
for (const [name, content] of [
  ["OIDC_CLIENT_ID", "benemetrics"],
  ["OIDC_METADATA", JSON.stringify(metadata)],
]) {
  const meta = document.createElement("meta");
  meta.setAttribute("data-oidc", "");
  meta.name = name!;
  meta.content = content!;
  document.head.append(meta);
}

let requests = 0;
globalThis.fetch = (async () => {
  requests += 1;
  return Response.json(metadata);
}) as unknown as typeof fetch;

const { getToken, setSessionTokens } = await import("@/lib/api");
const { signOut } = await import("@/lib/oidc");

it("asks the provider for nothing when the module loads", () => {
  expect(requests).toBe(0);
});

it("ends the provider's session so the sign out sticks", async () => {
  setSessionTokens({ idToken: "h.eyJncm91cHMiOltdfQ.s" });
  const visited = Promise.withResolvers<string>();
  window.location.assign = (url: string | URL) => visited.resolve(String(url));

  signOut();

  const url = new URL(await visited.promise);
  expect(`${url.origin}${url.pathname}`).toBe("https://idp.test/realms/r/logout");
  expect(url.searchParams.get("id_token_hint")).toBe("h.eyJncm91cHMiOltdfQ.s");
  expect(url.searchParams.get("post_logout_redirect_uri")).toBe("https://app.test/");
  expect(url.searchParams.get("client_id")).toBe("benemetrics");
  expect(getToken()).toBeNull();
  expect(requests).toBe(0);
});
