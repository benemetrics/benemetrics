/**
 * The suite's identity provider stub.
 *
 * The stub serves the discovery document and the JWKS over plain HTTP: the
 * OIDC client refuses an insecure issuer unless the deployment opts in
 * (OIDC_ALLOW_INSECURE_HTTP), and the suite does — a local stub has no
 * secret to protect. HTTPS is the recommendation for a real provider.
 *
 * The module configures the environment at import time: the backend
 * discovers the provider when it boots, so the variables must be set
 * before any test file imports it. When the discovery is unreachable the
 * provider stays unconfigured and the suite runs without it.
 */
import * as jose from "jose";
import {
  ensureSigningKey,
  persistPort,
  readPublicJwk,
  resolvePort,
} from "./oidc-fixture";

export const OIDC_CLIENT_ID = "e2e-oidc-client";

export interface SignOptions {
  audience?: string | string[];
  claims?: Record<string, unknown>;
  issuer?: string;
  expiresIn?: string | null;
  alg?: string;
}

export interface OidcProvider {
  issuer: string;
  clientId: string;
  /** The published JWK set (the stub's `/jwks`). */
  jwks: { keys: Record<string, unknown>[] };
  sign(options?: SignOptions): Promise<string>;
}

const shared = globalThis as {
  __sentryOidcProvider?: OidcProvider;
  __sentryOidcTrusted?: boolean;
};

let trusted = false;

async function startProvider(): Promise<OidcProvider> {
  const privateKey = await ensureSigningKey();
  const jwks = { keys: [readPublicJwk()] };

  let port = resolvePort();
  // The SPA discovers the provider from the browser, so the stub must allow
  // the cross-origin read (the UI and the stub are on different ports).
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "*",
  };
  const handler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const { pathname } = url;
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    const issuer = `http://localhost:${port}/`;
    if (pathname === "/.well-known/openid-configuration") {
      return Response.json(
        {
          issuer,
          jwks_uri: `${issuer}jwks`,
          authorization_endpoint: `${issuer}authorize`,
          token_endpoint: `${issuer}token`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "email", "profile", "groups"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
        },
        { headers: cors },
      );
    }
    if (pathname === "/jwks") return Response.json(jwks, { headers: cors });
    // The browser login: the stub approves immediately and redirects back
    // with a code, so the SPA's code exchange can be exercised end to end.
    if (pathname === "/authorize") {
      (globalThis as { __sentryOidcAuthorize?: string }).__sentryOidcAuthorize =
        url.search;
      const redirect = url.searchParams.get("redirect_uri");
      const state = url.searchParams.get("state") ?? "";
      if (!redirect)
        return new Response("missing redirect_uri", { status: 400 });
      const target = new URL(redirect);
      target.searchParams.set("code", "e2e-authorization-code");
      target.searchParams.set("state", state);
      return Response.redirect(target.toString(), 302);
    }
    if (pathname === "/token" && request.method === "POST") {
      const idToken = await new jose.SignJWT({
        sub: "oidc-user-1",
        email: "oidc@example.com",
        name: "SSO User",
        groups: ["admin"],
      })
        .setProtectedHeader({ alg: "RS256", kid: "e2e-key" })
        .setIssuer(issuer)
        .setAudience(OIDC_CLIENT_ID)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return Response.json(
        {
          access_token: "e2e-access-token",
          token_type: "Bearer",
          id_token: idToken,
        },
        { headers: cors },
      );
    }
    return new Response("not found", { status: 404, headers: cors });
  };

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({ port, fetch: handler });
  } catch {
    // The port is taken (another run): fall back to an ephemeral one and
    // remember it, so the issuer stays stable for the rest of the run.
    server = Bun.serve({ port: 0, fetch: handler });
    port = server.port ?? port;
    persistPort(port);
  }

  const issuer = `http://localhost:${port}/`;
  const provider: OidcProvider = {
    issuer,
    clientId: OIDC_CLIENT_ID,
    jwks,
    async sign(options: SignOptions = {}): Promise<string> {
      let jwt = new jose.SignJWT({
        email: "oidc@example.com",
        name: "OIDC User",
        ...options.claims,
      })
        .setProtectedHeader({ alg: options.alg ?? "RS256", kid: "e2e-key" })
        .setIssuer(options.issuer ?? issuer)
        .setAudience(options.audience ?? OIDC_CLIENT_ID)
        .setIssuedAt();
      if (options.expiresIn !== null) {
        jwt = jwt.setExpirationTime(options.expiresIn ?? "5m");
      }
      return jwt.sign(privateKey);
    },
  };

  // The backend discovers the provider when it boots and fails closed when
  // the discovery is unreachable, so the provider is only configured when
  // the document answers.
  try {
    const discovery = await fetch(`${issuer}.well-known/openid-configuration`);
    trusted = discovery.ok;
  } catch {
    console.warn(
      "[oidc] the provider stub is not reachable; the suite runs without it",
    );
  }

  shared.__sentryOidcTrusted = trusted;
  return provider;
}

export const oidcProvider: OidcProvider = (shared.__sentryOidcProvider ??=
  await startProvider());

// The environment is re-asserted for every test file: a file may point the
// browser at its own loopback provider, and the next file needs the
// backend's issuer back. Without a reachable discovery the provider stays
// unconfigured — the backend would fail closed on the discovery.
if (shared.__sentryOidcTrusted) {
  process.env.OIDC_ISSUER = oidcProvider.issuer;
  process.env.OIDC_CLIENT_ID = oidcProvider.clientId;
  process.env.OIDC_AUDIENCE = oidcProvider.clientId;
  // The stub speaks plain HTTP, so the OIDC client has to be told that the
  // insecure issuer is allowed.
  process.env.OIDC_ALLOW_INSECURE_HTTP = "true";
}

/** The identity id the backend derives from a verified token. */
export function identityId(subject: string): string {
  return `${oidcProvider.issuer}-${subject}`;
}
