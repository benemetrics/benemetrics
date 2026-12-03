import { redis } from "bun";

export const keys = {
  apps: {
    projects: "apps:projects",
    byPublicKey: (publicKey: string) => ({
      row: `apps:${publicKey}`,
      logConfig: `apps:${publicKey}:log-config`,
    }),
    byToken: (tokenHash: string) => ({ row: `apps:upload:${tokenHash}` }),
  },
  access: {
    ready: "access:ready",
    user: (identityId: string) => `access:user:${identityId}`,
    group: (group: string) => `access:group:${group}`,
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
  if (hit === undefined) return load();
  if (hit !== null) return JSON.parse(hit) as T;
  const value = await load();
  if (value != null)
    await redis
      .send("SET", [key, JSON.stringify(value), "EX", "3600", "NX"])
      .catch(() => {});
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
  await redis.send("SET", [key, JSON.stringify(value), "EX", "3600"]);
}

export async function forget({ row, ...leaves }: { row: string }) {
  const children = Object.values(leaves) as string[];
  await Promise.all([
    store(row, null),
    children.length > 0 && redis.send("DEL", children),
  ]);
}
