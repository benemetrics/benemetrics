import { redis } from "bun";

const loading = new Map<string, Promise<unknown>>();

export const appKey = (publicKey: string) => `app:${publicKey}`;

export function cached<T>(
  key: string,
  load: () => Promise<T>,
  scope = key,
): Promise<T> {
  const pending =
    (loading.get(key) as Promise<T> | undefined) ??
    lookup(key, load, scope).finally(() => loading.delete(key));
  loading.set(key, pending);
  return pending;
}

async function lookup<T>(key: string, load: () => Promise<T>, scope: string) {
  const generation = await redis
    .get(`generation:${scope}`)
    .catch(() => undefined);
  if (generation === undefined) return load();
  const entry = `${key}@${generation ?? 0}`;
  const hit = await redis.get(entry).catch(() => null);
  if (hit) return JSON.parse(hit) as T;
  const value = await load();
  if (value != null)
    await redis
      .send("SET", [entry, JSON.stringify(value), "EX", "3600"])
      .catch(() => {});
  return value;
}

export async function invalidate(scope: string): Promise<void> {
  const generation = `generation:${scope}`;
  await redis.incr(generation);
  await redis.expire(generation, 7200);
}
