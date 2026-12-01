import { env, redis } from "bun";
import { status, type Elysia } from "elysia";
import { appDAO } from "db/dao/apps";
import * as jose from "jose";
import * as client from "openid-client";
import { sentryKey } from "./domain/route-schemas";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import { cache } from "./cache";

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

type User = NonNullable<Awaited<ReturnType<typeof verifyWithIdP>>>;

export function requireAdmin(user: { isAdmin: boolean }): void {
  if (!user.isAdmin) throw status(403, { error: "Admin access required" });
}

export function isMutation(request: Request): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase());
}

/** Out of scope is a 404, so an id outside the scope is indistinguishable from one that does not exist. */
export function assertInScope(id: string, ids: string[]): void {
  if (!ids.includes(id)) throw status(404, "");
}

/** Not writable is a 403: the id exists in scope, but this identity may not change it. */
export function assertWritable(id: string, writableIds: string[]): void {
  if (!writableIds.includes(id))
    throw status(403, { error: "Write access required" });
}

export const projectsAndAppsPermissions = async (user: User) => {
  // Keyed by groups too: an IdP group change never invalidates this cache.
  const groups = [...user.groups].sort();
  // A scope computed before an invalidation is written under the old
  // generation, never read.
  const { write, value } = await cache.PERMISSIONS(
    `${(await redis.get("PERMISSIONS_GENERATION")) ?? "0"}:${user.id}:${groups.join(",")}`,
  );
  return (
    value ??
    write(
      user.isAdmin
        ? permissionGrantDAO.getAdminGrantWithPermissions()
        : permissionGrantDAO.getUserGrantWithPermissions(user.id, groups),
    )
  );
};

export const withPermissions = (app: Elysia) =>
  app.resolve(
    async (
      ctx: any,
    ): Promise<{
      user: User;
      perms: Awaited<ReturnType<typeof projectsAndAppsPermissions>>;
    }> => {
      if (ctx.perms) return { user: ctx.user, perms: ctx.perms };
      const [type, token] =
        ctx.request.headers.get("authorization")?.split(" ") ?? [];
      const user =
        type === "Bearer" && token ? await verifyWithIdP(token) : null;
      const perms = user && (await projectsAndAppsPermissions(user));
      if (!user || !perms?.admitted)
        throw status(401, {
          error: "Unauthorized - Admin authentication required",
        });
      if (isMutation(ctx.request) && !perms.canWrite)
        throw status(403, { error: "Write access required" });
      return { user, perms };
    },
  );

export async function invalidatePermissions(): Promise<void> {
  await redis.incr("PERMISSIONS_GENERATION");
}

// Sentry SDK authentication: the DSN public key is sent either as the
// `sentry_key` query parameter, inside the `X-Sentry-Auth` header,
// or (Vector log sink) as `X-Glitchlog-Key`.
export function extractSentryKey(request: Request): string | undefined {
  // Lowercased: stored keys are emitted lowercase and compared exactly.
  return (
    new URL(request.url).searchParams.get("sentry_key") ??
    request.headers.get("X-Sentry-Auth")?.match(/sentry_key=([^,]+)/)?.[1] ??
    request.headers.get("X-Glitchlog-Key") ??
    undefined
  )?.toLowerCase();
}

export async function evaluationScope(
  request: Request,
): Promise<{ projectId: string; publicKey: string }> {
  const invalid = status(401, {
    error: "A valid DSN key is required for flag evaluation",
  });
  const publicKey =
    extractSentryKey(request) ??
    request.headers.get("X-API-Key") ??
    request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!publicKey || !sentryKey.allows(publicKey)) throw invalid;
  const app = await appDAO.findByPublicKey(publicKey);
  if (!app) throw invalid;
  return { projectId: app.projectId, publicKey };
}
