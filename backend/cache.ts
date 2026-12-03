import { redis } from "bun";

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

export async function store(key: string, value: unknown): Promise<void> {
  await redis.send("SET", [key, JSON.stringify(value), "EX", "3600"]);
}
