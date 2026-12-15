import * as client from "openid-client";
import { useSyncExternalStore } from "react";
import authEnv from "./auth-env";
import {
  clearSession,
  getRefreshToken,
  getToken,
  readIdTokenClaims,
  readTokenExpiry,
  setSessionTokens,
  setUnauthorizedHandler,
} from "./api";

// OIDC authorization-code + PKCE from the browser. The backend verifies the
// resulting ID token against the provider's JWKS on every admin request
// (backend/auth.ts), so the ID token — not the access token — is the bearer
// credential we store.

const STATE_KEY = "benemetrics.oidc.state";
const VERIFIER_KEY = "benemetrics.oidc.verifier";
const RETURN_KEY = "benemetrics.oidc.returnTo";

const ISSUER = (authEnv["OIDC_ISSUER"] ?? "").replace(/\/+$/, "");
const CLIENT_ID = authEnv["OIDC_CLIENT_ID"] ?? "";
const SCOPES = ["openid", "groups", ...(authEnv["OIDC_SCOPES"] ?? "").split(/\s+/)]
  .filter((scope, index, all) => scope.length > 0 && all.indexOf(scope) === index)
  .join(" ");
const ALLOW_INSECURE_HTTP = authEnv["OIDC_ALLOW_INSECURE_HTTP"] === "true";

export const CALLBACK_PATH = "/auth/callback";
const LOGIN_PATH = "/";

let configurationPromise: Promise<client.Configuration | null> | null = null;

function sessionGet(key: string): string | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function sessionSet(key: string, value: string): void {
  try {
    sessionStorage?.setItem(key, value);
  } catch {}
}

function sessionRemove(key: string): void {
  try {
    sessionStorage?.removeItem(key);
  } catch {}
}

function getConfiguration(): Promise<client.Configuration | null> {
  if (typeof window === "undefined" || typeof document === "undefined" || !ISSUER || !CLIENT_ID)
    return Promise.resolve(null);
  configurationPromise ??= client
    .discovery(new URL(ISSUER), CLIENT_ID, undefined, client.None(), {
      timeout: 10,
      ...(ALLOW_INSECURE_HTTP ? { execute: [client.allowInsecureRequests] } : {}),
    })
    .catch((error: unknown) => {
      console.error("[auth] OIDC discovery failed:", error);
      return null;
    });
  return configurationPromise;
}

function isCallback(): boolean {
  return window.location.pathname.replace(/\/+$/, "") === CALLBACK_PATH.replace(/\/+$/, "");
}

async function startLogin(configuration: client.Configuration): Promise<void> {
  // A provider error already came back once: render the app instead of
  // bouncing into the same failing flow forever.
  if (new URLSearchParams(window.location.search).has("auth_error")) return;

  const verifier = client.randomPKCECodeVerifier();
  const challenge = await client.calculatePKCECodeChallenge(verifier);
  const state = client.randomState();
  sessionSet(STATE_KEY, state);
  sessionSet(VERIFIER_KEY, verifier);
  if (!isCallback()) {
    sessionSet(
      RETURN_KEY,
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    );
  }

  const url = client.buildAuthorizationUrl(configuration, {
    redirect_uri: `${window.location.origin}${CALLBACK_PATH}`,
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  window.location.assign(url.href);
}

async function completeLogin(configuration: client.Configuration): Promise<boolean> {
  const params = new URLSearchParams(window.location.search);
  if (params.has("error")) {
    params.delete("error");
    params.delete("error_description");
    history.replaceState(null, "", `${LOGIN_PATH}?auth_error=1`);
    return false;
  }

  const code = params.get("code");
  const state = params.get("state");
  const expectedState = sessionGet(STATE_KEY);
  const verifier = sessionGet(VERIFIER_KEY);
  sessionRemove(STATE_KEY);
  sessionRemove(VERIFIER_KEY);

  if (!code || !state || !verifier || state !== expectedState) return false;

  const tokens = await client.authorizationCodeGrant(configuration, new URL(window.location.href), {
    expectedState,
    idTokenExpected: true,
    pkceCodeVerifier: verifier,
  });

  if (!tokens.id_token) {
    throw new Error("OIDC provider did not return an ID token");
  }
  const expiresIn = tokens.expiresIn();
  setSessionTokens({
    idToken: tokens.id_token,
    refreshToken: tokens.refresh_token ?? null,
    expiresAt:
      expiresIn !== undefined ? Date.now() + expiresIn * 1000 : readTokenExpiry(tokens.id_token),
  });
  const returnTo = sessionGet(RETURN_KEY);
  sessionRemove(RETURN_KEY);
  // Only same-origin paths: reject protocol-relative URLs (`//host`).
  history.replaceState(
    null,
    "",
    returnTo?.startsWith("/") && !returnTo.startsWith("//") ? returnTo : LOGIN_PATH,
  );
  return true;
}

let refreshPromise: Promise<boolean> | null = null;

async function refresh(configuration: client.Configuration): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return false;
  refreshPromise ??= client
    .refreshTokenGrant(configuration, refreshToken)
    .then((tokens) => {
      const idToken = tokens.id_token ?? getToken();
      if (!idToken) return false;
      const expiresIn = tokens.expiresIn();
      setSessionTokens({
        idToken,
        refreshToken: tokens.refresh_token ?? refreshToken,
        expiresAt:
          expiresIn !== undefined ? Date.now() + expiresIn * 1000 : readTokenExpiry(idToken),
      });
      return true;
    })
    .catch((error: unknown) => {
      console.error("[auth] OIDC refresh failed:", error);
      return false;
    })
    .finally(() => {
      refreshPromise = null;
    });
  return refreshPromise;
}

export async function bootstrapOidc(): Promise<void> {
  const configuration = await getConfiguration();
  if (!configuration) return;

  try {
    if (isCallback()) {
      await completeLogin(configuration);
      return;
    }

    const token = getToken();
    if (token) {
      const expiry = readTokenExpiry(token);
      if (expiry === null || expiry - 30_000 > Date.now()) return;
      if (await refresh(configuration)) return;
    }
    clearSession();
    await startLogin(configuration);
  } catch (error) {
    console.error("[auth] OIDC bootstrap failed:", error);
    clearSession();
    // Drop the callback query before rendering so a failed exchange does not
    // leave the stale code in the URL.
    if (isCallback()) {
      history.replaceState(null, "", `${LOGIN_PATH}?auth_error=1`);
    }
  }
}

setUnauthorizedHandler(async () => {
  const configuration = await getConfiguration();
  if (!configuration) return false;
  if (await refresh(configuration)) return true;
  clearSession();
  try {
    await startLogin(configuration);
  } catch (error) {
    console.error("[auth] OIDC recovery failed:", error);
  }
  return false;
});

// The provider's own session ends too: starting a login while it lives would
// sign the user straight back in.
export function signOut(): void {
  const idToken = getToken();
  clearSession();
  void getConfiguration().then((configuration) => {
    if (!configuration) return window.location.reload();
    if (!configuration.serverMetadata().end_session_endpoint) return void startLogin(configuration);
    window.location.assign(
      client.buildEndSessionUrl(configuration, {
        ...(idToken && { id_token_hint: idToken }),
        post_logout_redirect_uri: `${window.location.origin}${LOGIN_PATH}`,
      }).href,
    );
  });
}

export function currentUser(): {
  name?: string;
  email?: string;
  isAuthenticated: boolean;
  isAdmin: boolean;
} {
  return { isAuthenticated: Boolean(getToken()), ...readIdTokenClaims() };
}

export function useCurrentUser() {
  const token = useSyncExternalStore(() => () => {}, getToken, () => null);
  return token ? currentUser() : { isAuthenticated: false, isAdmin: false, name: undefined, email: undefined };
}
