import { CLIENT_ID, ISSUER, OIDC_PORT, adminToken, signingKey } from "./lib";

const { publicJwk } = await signingKey();
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "*" };

Bun.serve({
  port: OIDC_PORT,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (url.pathname === "/.well-known/openid-configuration")
      return Response.json(
        {
          issuer: ISSUER,
          jwks_uri: `${ISSUER}/jwks`,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "email", "profile", "groups"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
        },
        { headers: cors },
      );
    if (url.pathname === "/jwks") return Response.json({ keys: [publicJwk] }, { headers: cors });
    if (url.pathname === "/authorize") {
      const target = new URL(url.searchParams.get("redirect_uri")!);
      target.searchParams.set("code", "proff-code");
      target.searchParams.set("state", url.searchParams.get("state") ?? "");
      return Response.redirect(target.toString(), 302);
    }
    if (url.pathname === "/token") {
      const token = await adminToken("1h");
      return Response.json({ access_token: token, token_type: "Bearer", id_token: token, expires_in: 3600 }, { headers: cors });
    }
    return new Response("not found", { status: 404, headers: cors });
  },
});
console.log(`oidc stub ${ISSUER} (client ${CLIENT_ID})`);
