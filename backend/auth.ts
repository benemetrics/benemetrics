import { env } from "bun";
import { status } from "elysia";
import { appDAO } from "db/dao/apps";
import { appQueryKeyDAO } from "db/dao/app-query-keys";
import type { AppKeys } from "db/schema/apps";
import * as jose from "jose";
import * as client from "openid-client";
import { cached, forget, keys } from "./cache";

export const oidcMetadata = (
  env.OIDC_ISSUER && env.OIDC_CLIENT_ID
    ? await client.discovery(
        new URL(env.OIDC_ISSUER),
        env.OIDC_CLIENT_ID,
        undefined,
        undefined,
        env.OIDC_ALLOW_INSECURE_HTTP === "true"
          ? { execute: [client.allowInsecureRequests] }
          : undefined,
      )
    : null
)?.serverMetadata();
const jwks = oidcMetadata?.jwks_uri
  ? jose.createRemoteJWKSet(new URL(oidcMetadata.jwks_uri), {
      timeoutDuration: 5_000,
      cacheMaxAge: 600_000,
    })
  : null;

export const verifyWithIdP = async (token: string) => {
  if (!jwks) return null;
  const clientId = env.OIDC_CLIENT_ID;
  try {
    const { payload } = await jose.jwtVerify(token, jwks, {
      audience: clientId,
      requiredClaims: ["exp"],
      clockTolerance: 5,
      issuer: env.OIDC_ISSUER,
    });

    if (payload.azp !== undefined && payload.azp !== clientId) return null;
    const raw = payload[env.OIDC_GROUPS_CLAIM ?? "groups"];
    const groups = new Set(
      (Array.isArray(raw)
        ? raw
        : typeof raw === "string"
          ? raw.split(/[\s,;|]+/)
          : []
      )
        .map((group) => String(group).trim().toLowerCase())
        .filter((group) => group.length > 0),
    );
    return { id: `${payload.iss}-${payload.sub}`, groups };
  } catch (error) {
    if (!(error instanceof jose.errors.JOSEError) || error.code === "ERR_JWKS_TIMEOUT")
      console.error("[auth] Cannot verify against the identity provider:", error instanceof Error ? error.name : "unknown error");
    return null;
  }
};

export type User = NonNullable<Awaited<ReturnType<typeof verifyWithIdP>>>;

export async function bearerUser(request: Request): Promise<User> {
  const [type, token] = request.headers.get("authorization")?.split(" ") ?? [];
  const user = type === "Bearer" && token ? await verifyWithIdP(token) : null;
  if (!user) throw status(401, { error: "Unauthorized" });
  return user;
}

/** The app and project of an `Authorization: ApiKey <query key>` header, if it names a key. */
export async function keyScope(request: Request) {
  const key = request.headers
    .get("authorization")
    ?.match(/^ApiKey\s+(\S+)$/i)?.[1];
  const tokenHash = key && Bun.SHA256.hash(key, "hex");
  return tokenHash
    ? (
        await cached(keys.apps.byQueryKey(tokenHash), {
          scope: () => appQueryKeyDAO.authenticate(tokenHash),
        })
      ).scope
    : undefined;
}

export function isMutation(request: Request): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase());
}

/** The cache roots of the apps' ingest key and source map upload token. */
export const appRoots = (gone: AppKeys[]) =>
  gone.flatMap(({ publicKey, tokenHash }) => [
    keys.apps.byPublicKey(publicKey),
    ...(tokenHash ? [keys.apps.byToken(tokenHash)] : []),
  ]);

/**
 * Retires every cached value of the deleted apps, the access answers
 * included (they live in the scopes tree); nothing when none was deleted.
 * Call after the commit. The project delete job forgets `appRoots` alone:
 * the route already retired the scopes, and its apps are out of reach.
 */
export const forgetApps = async (gone: AppKeys[]) => {
  if (gone.length > 0) await forget(keys.scopes, ...appRoots(gone));
};

function publicKey(request: Request) {
  const key = (
    new URL(request.url).searchParams.get("sentry_key") ??
    request.headers.get("X-Sentry-Auth")?.match(/sentry_key=([^,]+)/)?.[1] ??
    request.headers.get("X-Glitchlog-Key")
  )?.toLowerCase();
  if (!key || !/^[0-9a-f]{32}$/.test(key))
    throw status(401, { error: "Unauthorized - Invalid DSN" });
  return key;
}

export async function authorizedApp({ request }: { request: Request }) {
  const key = publicKey(request);
  const { app } = await cached(keys.apps.byPublicKey(key), {
    app: () => appDAO.findByPublicKey(key),
  });
  if (!app) throw status(401, { error: "Unauthorized - Invalid DSN" });
  return { app };
}
