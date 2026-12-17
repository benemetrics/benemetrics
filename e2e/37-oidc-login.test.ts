/**
 * E2E: OIDC login flow from startup.
 *
 * With the provider configured and no credential stored, the SPA redirects
 * to the provider's authorization endpoint (authorization code + PKCE via
 * openid-client), exchanges the code in the browser, stores the returned ID
 * token and renders the authenticated UI. The token must then authenticate
 * the admin API.
 *
 * The suite's provider stub approves immediately and signs with the shared
 * fixture key, so the backend verifies the ID token against its JWKS.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { app, ADMIN_JWT, primeSession } from "./test-helpers";
import { oidcProvider } from "./oidc-provider";
import { claimErrors } from "./self-tracking";
import { waitForTextInUI } from "./ui-helpers";

let baseUrl = "";
let view: Bun.WebView;

beforeAll(async () => {
  claimErrors(/Minified React error #418/, 1);
  app.listen(0);
  baseUrl = `http://localhost:${(app as any).server.port}`;

  view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
  // No credential: the SPA must enter the provider login flow and come back
  // authenticated.
  await view.navigate(`${baseUrl}/overview`);
});

afterAll(async () => {
  await view?.close();
  (app as any).server?.stop(true);
});

describe("OIDC login from startup", () => {
  it("redirects to the provider with PKCE and returns authenticated", async () => {
    await waitForTextInUI(view, "SSO User");

    const authorize = (globalThis as { __sentryOidcAuthorize?: string })
      .__sentryOidcAuthorize;
    expect(authorize).toBeTruthy();
    const params = new URLSearchParams(authorize!);
    expect(params.get("client_id")).toBe(oidcProvider.clientId);
    expect(params.get("response_type")).toBe("code");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toBeTruthy();
    expect(params.get("state")).toBeTruthy();
    expect(params.get("redirect_uri")).toBe(`${baseUrl}/auth/callback`);
  }, 40000);

  it("stores the ID token as the bearer credential", async () => {
    const stored = await view.evaluate(
      `sessionStorage.getItem("benemetrics.credential")`,
    );
    expect(typeof stored).toBe("string");
    expect(String(stored).split(".")).toHaveLength(3);

    const response = await fetch(`${baseUrl}/api/projects`, {
      headers: { Authorization: `Bearer ${stored}` },
    });
    expect(response.status).toBe(200);
  });

  it("authenticates with a stored admin credential without a login round-trip", async () => {
    await primeSession(view, baseUrl, ADMIN_JWT);
    await view.navigate(`${baseUrl}/overview`);
    // The header shows the stored token's identity, not the login's.
    await waitForTextInUI(view, "OIDC User");
  });
});
