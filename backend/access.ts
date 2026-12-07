import { redis } from "bun";
import { scopeDAO, type Scope } from "db/dao/permissions/scope";
import { cached, keys, version } from "./cache";
import type { User } from "./auth";

export type Access = ReturnType<typeof accessFor>;

// What a user may reach, the same way for every user (admins reach projects
// through the admin rule). Under the `scopes` version, per user and IdP
// groups (`owner`), Redis holds the user's sources (`<owner>`), the answer for
// each project asked about or listed (`<owner>:<projectId>`) and for each app
// (`<owner>:app:<appId>`, with its project: an app never moves). A grant,
// rule, project or app delete retires them all with one `forget(keys.scopes)`,
// so every check is two round trips on a hit. Out of reach is a miss, never
// stored.
export function accessFor(user: User) {
  const owner = JSON.stringify([user.id, ...[...user.groups].sort()]);
  const sources = async () =>
    (
      await cached(keys.scopes, {
        [owner]: () => scopeDAO.sources(user.id, [...user.groups]),
      })
    )[owner]!;
  const project = async (projectId: string) =>
    (
      await cached(keys.scopes, {
        [`${owner}:${projectId}`]: async () =>
          scopeDAO.check(await sources(), projectId),
      })
    )[`${owner}:${projectId}`] ?? undefined;

  return {
    project: async (projectId: string) => {
      const access = await project(projectId);
      return access && { id: projectId, writable: access.writable };
    },
    app: async (appId: string) => {
      const access = (
        await cached(keys.scopes, {
          [`${owner}:app:${appId}`]: async () =>
            scopeDAO.app(await sources(), appId),
        })
      )[`${owner}:app:${appId}`] ?? undefined;
      return access && { id: appId, ...access };
    },
    /**
     * Runs a project list over a page of the user's scope and stores each
     * listed project's answer, under the version read before the query: a
     * grant change during the query retires what it stores.
     */
    list: async <T extends { id: string; canWrite: boolean }>(
      page: { cursor?: string; limit?: number },
      load: (scope: Scope) => Promise<T[]>,
    ) => {
      const prefix = `${keys.scopes}:${await version(keys.scopes)}:${owner}`;
      const rows = await load(scopeDAO.page(await sources(), page));
      await Promise.all(
        rows.map(({ id, canWrite }) =>
          redis.send("SET", [
            `${prefix}:${id}`,
            JSON.stringify({ writable: canWrite }),
            "EX",
            "300",
          ]),
        ),
      );
      return rows;
    },
  };
}
