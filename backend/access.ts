import { scopeDAO } from "db/dao/permissions/scope";
import { cached, keys } from "./cache";
import type { User } from "./auth";

export type Access = ReturnType<typeof accessFor>;

// What a user may reach, the same way for every user (admins reach projects
// through the admin rule). Under the `scopes` version, per user id, Redis
// holds the answer for each project opened (`<userId>:<projectId>`) and for
// each app (`<userId>:app:<appId>`, with its project: an app never moves). A
// list is never cached: it would store a key per listed project, most never
// opened. A grant, rule, project or app delete retires them all with one
// `forget(keys.scopes)`, so every check is two round trips on a hit and one
// query on a miss. Out of reach is a miss, never stored, so a group the IdP
// adds applies at once; one it removes stops granting within the 300s TTL.
export function accessFor(user: User) {
  const groups = [...user.groups];

  return {
    isAdmin: user.groups.has((process.env.OIDC_ADMIN_GROUP ?? "admin").toLowerCase()),
    project: async (projectId: string) => {
      const key = `${user.id}:${projectId}`;
      const access = (
        await cached(keys.scopes, {
          [key]: () => scopeDAO.check(user.id, groups, projectId),
        })
      )[key];
      return access ? { id: projectId, writable: access.writable } : undefined;
    },
    app: async (appId: string) => {
      const key = `${user.id}:app:${appId}`;
      const access = (
        await cached(keys.scopes, {
          [key]: () => scopeDAO.app(user.id, groups, appId),
        })
      )[key];
      return access ? { id: appId, ...access } : undefined;
    },
    /** A page of the user's scope, for a project list to join. */
    scope: (page: { cursor?: string; limit?: number }) =>
      scopeDAO.page(user.id, groups, page),
  };
}
