import authEnv from "./auth-env";
const TOKEN_KEY = "benemetrics.credential";
export const REFRESH_KEY = "benemetrics.refresh";
export const EXPIRES_KEY = "benemetrics.expires";

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  try {
    return storage()?.getItem(TOKEN_KEY) ?? null;
  } catch {
    return null;
  }
}

export function getRefreshToken(): string | null {
  try {
    return storage()?.getItem(REFRESH_KEY) ?? null;
  } catch {
    return null;
  }
}

export function setSessionTokens(options: {
  idToken: string | null;
  refreshToken?: string | null;
  expiresAt?: number | null;
}): void {
  try {
    const store = storage();
    if (!store) return;
    if (options.idToken) store.setItem(TOKEN_KEY, options.idToken);
    else store.removeItem(TOKEN_KEY);
    if (options.refreshToken) store.setItem(REFRESH_KEY, options.refreshToken);
    else store.removeItem(REFRESH_KEY);
    if (options.expiresAt) store.setItem(EXPIRES_KEY, String(options.expiresAt));
    else store.removeItem(EXPIRES_KEY);
  } catch {}
}

export function clearSession(): void {
  setSessionTokens({ idToken: null, refreshToken: null, expiresAt: null });
}

function decodePayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4))) as unknown;
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Decodes the ID token payload for display claims (name/email) — no
 * signature check here; the backend verifies the JWT on every request. */
export function readIdTokenClaims(): {
  name?: string;
  email?: string;
  sub?: string;
  isAdmin: boolean;
} {
  const idToken = getToken();
  if (!idToken) return { isAdmin: false };
  const claims = decodePayload(idToken);
  if (!claims) return { isAdmin: false };
  const raw = claims[authEnv["OIDC_GROUPS_CLAIM"] ?? "groups"];
  const groups = (
    Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,;|]+/) : []
  ).map((group) => String(group).trim().toLowerCase());
  return {
    isAdmin: groups.includes((authEnv["OIDC_ADMIN_GROUP"] ?? "admin").toLowerCase()),
    ...(typeof claims["name"] === "string" ? { name: claims["name"] } : {}),
    ...(typeof claims["email"] === "string" ? { email: claims["email"] } : {}),
    ...(typeof claims["sub"] === "string" ? { sub: claims["sub"] } : {}),
  };
}

export function readTokenExpiry(idToken: string | null = getToken()): number | null {
  if (!idToken) return null;
  const claims = decodePayload(idToken);
  const exp = claims?.["exp"];
  return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : null;
}

type UnauthorizedHandler = () => Promise<boolean>;

let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

/** A request with the session's bearer token, sent again once after a refresh on 401. */
export async function authorizedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const request = (): Promise<Response> => {
    const headers = new Headers(init.headers);
    const token = getToken();
    if (token && !headers.has("authorization")) {
      headers.set("authorization", `Bearer ${token}`);
    }
    return fetch(path, { ...init, headers });
  };

  const response = await request();
  return response.status === 401 && unauthorizedHandler && (await unauthorizedHandler())
    ? request()
    : response;
}

export function appDsn(app: { publicKey: string }): string {
  return `${window.location.protocol}//${app.publicKey}@${window.location.host}/1`;
}

export function appOtlpUrl(app: { publicKey: string }, signal: "traces" | "metrics" | "logs"): string {
  return `${window.location.origin}/api/1/otlp/v1/${signal}?sentry_key=${app.publicKey}`;
}

export function appLogUrl(app: { publicKey: string }): string {
  return `${window.location.origin}/api/1/logs?sentry_key=${app.publicKey}`;
}
