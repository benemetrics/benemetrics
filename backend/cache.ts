import { redis } from "bun";
import { observability } from "./observability";

// Every cached tree has a root. Its values live at `<root>:<version>:<field>`
// and its counter at `<root>:v`. A writer bumps the counter after its commit,
// which retires the whole tree at once: a reader that loaded the old row
// before the commit fills it under the old version, where nobody reads.
export const keys = {
  apps: {
    byPublicKey: (publicKey: string) => `apps:${publicKey}`,
    byToken: (tokenHash: string) => `apps:upload:${tokenHash}`,
    byQueryKey: (tokenHash: string) => `apps:query:${tokenHash}`,
  },
  flags: (projectId: string) => `flags:${projectId}`,
  issues: (appId: string) => `issues:${appId}`,
  sourceMaps: (appId: string) => `sourcemaps:${appId}`,
  releases: (projectId: string, appId: string) => `releases:${projectId}:${appId}`,
  scopes: "scopes",
  alerts: { sweeperLock: "alerts:sweeper:lock" },
  llm: { rollupLock: "llm:rollup:lock" },
};

/** The root's current version: values are read and filled under it. */
export async function version(root: string): Promise<string> {
  return (await redis.get(`${root}:v`)) ?? "0";
}

/**
 * Reads the fields of a tree, loading and filling the missing ones. Two
 * round trips on a hit: the version, then every field in one MGET.
 */
export async function cached<T extends Record<string, unknown>>(
  root: string,
  loads: { [K in keyof T]: () => Promise<T[K]> },
): Promise<{ [K in keyof T]: Exclude<T[K], undefined> | null }> {
  return observability.span({ name: "cached", op: "cache.get", attributes: { "cache.key": root } }, async () => {
    const fields = Object.keys(loads) as (keyof T & string)[];
    const prefix = `${root}:${await version(root)}`;
    const hits = (await redis.send(
      "MGET",
      fields.map((field) => `${prefix}:${field}`),
    )) as (string | null)[];
    observability.annotate({ "cache.hit": hits.every((hit) => hit != null) });
    return Object.fromEntries(
      await Promise.all(
        fields.map(async (field, i) => {
          const hit = hits[i];
          if (hit != null) return [field, JSON.parse(hit)];
          // A miss is never stored: keys come from callers, so storing them
          // would let anyone fill Redis with arbitrary ones.
          const value = (await loads[field]()) ?? null;
          if (value !== null)
            await redis.send("SET", [
              `${prefix}:${field}`,
              JSON.stringify(value),
              "EX",
              "300",
            ]);
          return [field, value];
        }),
      ),
    ) as { [K in keyof T]: Exclude<T[K], undefined> | null };
  });
}

/**
 * Retires every value under the roots; call after the commit. The counter
 * outlives every value, so when it expires and restarts nothing older is
 * left under the reused versions.
 */
export async function forget(...roots: string[]): Promise<void> {
  await Promise.all(
    roots.flatMap((root) => [
      redis.incr(`${root}:v`),
      redis.expire(`${root}:v`, 3600),
    ]),
  );
}
