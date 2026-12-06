import { env, redis } from "bun";
import { appDAO } from "db/dao/apps";
import { cached, keys, version } from "./cache";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import type { User } from "./auth";

type Scope = Awaited<ReturnType<typeof permissionGrantDAO.scope>>;

export type Access = ReturnType<typeof accessFor>;

// Per user and IdP groups, two Redis sets hold the readable ids ("<id>") and
// the writable ones ("<id>:w"); "*" marks a loaded set. Admins share one
// pair. The sets sit under the `scopes` version, so a grant or rule change
// retires them all with one `forget(keys.scopes)`.
// Shared by the authenticated resolver and the NATS auth callout.
export function accessFor(user: User) {
  const admin = user.groups.has(
    (env.OIDC_ADMIN_GROUP ?? "admin").toLowerCase(),
  );
  const owner = admin
    ? "admin"
    : JSON.stringify([user.id, ...[...user.groups].sort()]);
  const sets = async () =>
    `${keys.scopes}:${await version(keys.scopes)}:${owner}`;

  const load = async (prefix: string): Promise<Scope> => {
    const scope = await (admin
      ? permissionGrantDAO.adminScope()
      : permissionGrantDAO.scope(user.id, [...user.groups]));
    const members = (entries: { id: string; writable: boolean }[]) => [
      "*",
      ...entries.map(({ id, writable }) => (writable ? `${id}:w` : id)),
    ];
    await Promise.all(
      (["apps", "projects"] as const).flatMap((kind) => [
        redis.send("SADD", [`${prefix}:${kind}`, ...members(scope[kind])]),
        redis.expire(`${prefix}:${kind}`, 300),
      ]),
    );
    return scope;
  };

  const lookup = async (kind: "apps" | "projects", id: string) => {
    const prefix = await sets();
    const [read, write, loaded] = (await redis.send("SMISMEMBER", [
      `${prefix}:${kind}`,
      id,
      `${id}:w`,
      "*",
    ])) as number[];
    if (loaded) return read || write ? { writable: write === 1 } : undefined;
    const entry = (await load(prefix))[kind].find((entry) => entry.id === id);
    return entry && { writable: entry.writable };
  };

  return {
    app: async (appId: string) => {
      // An app never moves project, so the mapping is cached for all users.
      const [access, { project }] = await Promise.all([
        lookup("apps", appId),
        cached(keys.apps.byId(appId), {
          project: () => appDAO.findProjectId(appId),
        }),
      ]);
      return access && project
        ? { id: appId, projectId: project, writable: access.writable }
        : undefined;
    },
    project: async (projectId: string) => {
      const access = await lookup("projects", projectId);
      return access && { id: projectId, writable: access.writable };
    },
    projectIds: async () => {
      const prefix = await sets();
      const members = (await redis.send("SMEMBERS", [
        `${prefix}:projects`,
      ])) as string[];
      return members.includes("*")
        ? members
            .filter((member) => member !== "*")
            .map((member) => member.split(":")[0]!)
        : (await load(prefix)).projects.map(({ id }) => id);
    },
  };
}
