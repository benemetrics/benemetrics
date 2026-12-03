import { env } from "bun";
import { status } from "elysia";
import { appDAO } from "db/dao/apps";
import * as jose from "jose";
import * as client from "openid-client";
import { accessDAO, type Access } from "db/dao/permissions/access";
import { cached, store } from "./cache";

const jwksURI = (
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
)?.serverMetadata().jwks_uri;
const jwks = jwksURI
  ? jose.createRemoteJWKSet(new URL(jwksURI), {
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
    return {
      id: `${payload.iss}-${payload.sub}`,
      groups,
      isAdmin: groups.has((env.OIDC_ADMIN_GROUP ?? "admin").toLowerCase()),
    };
  } catch (error) {
    console.log(error);
    return null;
  }
};

export function requireAdmin(user: { isAdmin: boolean }): void {
  if (!user.isAdmin) throw status(403, { error: "Admin access required" });
}

function isMutation(request: Request): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase());
}

export function assertAccess({
  request,
  perms,
  projectId,
}: {
  request: Request;
  perms: Access | null;
  projectId: string;
}) {
  const writable = perms?.[projectId];
  if (perms && (writable === undefined || (!writable && isMutation(request))))
    throw status(404, "");
}

export async function appProject({
  params: { appId },
}: {
  params: { appId: string };
}) {
  const projectId = await accessDAO.projectOf(appId);
  if (!projectId) throw status(404, "");
  return { projectId };
}

export async function permissions({ request }: { request: Request }) {
  const [type, token] = request.headers.get("authorization")?.split(" ") ?? [];
  const user = type === "Bearer" && token ? await verifyWithIdP(token) : null;
  if (!user)
    throw status(401, {
      error: "Unauthorized - Admin authentication required",
    });
  if (user.isAdmin) return { user, perms: null };
  const perms = await accessDAO.read(user.id, [...user.groups]);
  if (!perms)
    throw status(401, {
      error: "Unauthorized - Admin authentication required",
    });
  if (isMutation(request) && !Object.values(perms).includes(true))
    throw status(403, { error: "Write access required" });
  return { user, perms };
}

export async function forgetApps(
  gone: { publicKey: string; tokenHash: string | null }[],
) {
  await Promise.all(
    gone.flatMap(({ publicKey, tokenHash }) => [
      store(`dsn:${publicKey}`, null),
      tokenHash && store(`upload:${tokenHash}`, null),
    ]),
  );
}

export async function authorizedApp({ request }: { request: Request }) {
  const key = (
    new URL(request.url).searchParams.get("sentry_key") ??
    request.headers.get("X-Sentry-Auth")?.match(/sentry_key=([^,]+)/)?.[1] ??
    request.headers.get("X-Glitchlog-Key")
  )?.toLowerCase();
  const app =
    key && /^[0-9a-f]{32}$/.test(key)
      ? await cached(`dsn:${key}`, () => appDAO.findByPublicKey(key))
      : undefined;
  if (!app) throw status(401, { error: "Unauthorized - Invalid DSN" });
  return { app };
}
