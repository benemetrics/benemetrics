import { env, redis } from "bun";
import { appDAO } from "db/dao/apps";
import { cached, keys } from "./cache";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import type { User } from "./auth";

type Scope = Awaited<ReturnType<typeof permissionGrantDAO.scope>>;

export type Access = ReturnType<typeof accessFor>;

const TTL = "3600";

// Per user, two Redis sets hold the readable ids ("<id>") and the writable
// ones ("<id>:w"); "*" marks a loaded set. Admins share `user:admin`. The
// groups the sets were built from are cached too, so an IdP group change
// reloads them on the next request.
// Shared by the authenticated resolver and the NATS auth callout.
export function accessFor(user: User) {
  const admin = user.groups.has(
    (env.OIDC_ADMIN_GROUP ?? "admin").toLowerCase(),
  );
  const prefix = admin ? "user:admin" : `user:${user.id}`;
  const groups = [...user.groups].sort().join(",");

  const load = async (): Promise<Scope> => {
    const scope = await (admin
      ? permissionGrantDAO.adminScope()
      : permissionGrantDAO.scope(user.id, [...user.groups]));
    const members = (entries: { id: string; writable: boolean }[]) => [
      "*",
      ...entries.map(({ id, writable }) => (writable ? `${id}:w` : id)),
    ];
    await Promise.all([
      redis.send("DEL", [`${prefix}:apps`, `${prefix}:projects`]),
      redis.send("SADD", [`${prefix}:apps`, ...members(scope.apps)]),
      redis.send("SADD", [`${prefix}:projects`, ...members(scope.projects)]),
      redis.send("EXPIRE", [`${prefix}:apps`, TTL]),
      redis.send("EXPIRE", [`${prefix}:projects`, TTL]),
      redis.send("SET", [`${prefix}:groups`, groups, "EX", TTL]),
    ]);
    return scope;
  };

  const lookup = async (kind: "apps" | "projects", id: string) => {
    const [cachedGroups, [read, write, loaded]] = await Promise.all([
      admin ? groups : redis.get(`${prefix}:groups`),
      redis.send("SMISMEMBER", [`${prefix}:${kind}`, id, `${id}:w`, "*"]),
    ]);
    if (loaded && cachedGroups === groups)
      return read || write ? { writable: write === 1 } : undefined;
    const entry = (await load())[kind].find((entry) => entry.id === id);
    return entry && { writable: entry.writable };
  };

  return {
    app: async (appId: string) => {
      // An app never moves project, so the mapping is cached for all users.
      const [access, projectId] = await Promise.all([
        lookup("apps", appId),
        cached(keys.apps.byId(appId).project, () =>
          appDAO.findProjectId(appId),
        ),
      ]);
      return access && projectId
        ? { id: appId, projectId, writable: access.writable }
        : undefined;
    },
    project: async (projectId: string) => {
      const access = await lookup("projects", projectId);
      return access && { id: projectId, writable: access.writable };
    },
    projectIds: async () => {
      const members = (await redis.send("SMEMBERS", [
        `${prefix}:projects`,
      ])) as string[];
      return members.includes("*") &&
        (admin || (await redis.get(`${prefix}:groups`)) === groups)
        ? members
            .filter((member) => member !== "*")
            .map((m) => m.split(":")[0]!)
        : (await load()).projects.map(({ id }) => id);
    },
  };
}
