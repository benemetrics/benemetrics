import { redis } from "bun";

export const keys = {
  apps: {
    byId: (id: string) => ({ project: `apps:${id}:project` }),
    byPublicKey: (publicKey: string) => ({
      row: `apps:${publicKey}`,
      logConfig: `apps:${publicKey}:log-config`,
    }),
    byToken: (tokenHash: string) => ({ row: `apps:upload:${tokenHash}` }),
  },
  alerts: { sweeperLock: "alerts:sweeper:lock" },
};

const loading = new Map<string, Promise<unknown>>();

export function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const pending =
    (loading.get(key) as Promise<T> | undefined) ??
    lookup(key, load).finally(() => loading.delete(key));
  loading.set(key, pending);
  return pending;
}

async function lookup<T>(key: string, load: () => Promise<T>) {
  const hit = await redis.get(key).catch(() => undefined);
  if (hit != null) return JSON.parse(hit) as T;
  const value = await load();
  if (hit === null && value != null) await store(key, value).catch(() => {});
  return value;
}

export async function cachedMany<T extends unknown[]>(entries: {
  [I in keyof T]: [string, () => Promise<T[I]>];
}): Promise<T> {
  const hits = (await redis
    .send(
      "MGET",
      entries.map(([key]) => key),
    )
    .catch(() => undefined)) as (string | null)[] | undefined;
  return Promise.all(
    entries.map(([key, load], i) => {
      const hit = hits?.[i];
      return hit == null ? cached(key, load) : JSON.parse(hit);
    }),
  ) as Promise<T>;
}

export async function store(key: string, value: unknown): Promise<void> {
  await redis.send("SET", [key, JSON.stringify(value), "EX", "300"]);
}

export async function forget(node: Record<string, string>) {
  await redis.send("DEL", Object.values(node));
}

// Drops every cached permission scope (`user:<id>:*`, `user:admin:*`). Call
// after any write that changes who sees which project or app.
export async function dropAllScopes(): Promise<void> {
  let cursor = "0";
  do {
    const [next, found] = (await redis.send("SCAN", [
      cursor,
      "MATCH",
      "user:*",
      "COUNT",
      "1000",
    ])) as [string, string[]];
    if (found.length > 0) await redis.send("DEL", found);
    cursor = next;
  } while (cursor !== "0");
}
