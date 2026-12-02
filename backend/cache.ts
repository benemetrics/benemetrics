import { redis } from "bun";
import type { Pipeline } from "shared/log-pipeline";
import type { permissionGrantDAO } from "db/dao/permissions/grants";

const store = async <T>(seconds: number, key: string) => {
  const raw = await redis.get(key);
  return {
    value: raw ? (JSON.parse(raw) as T) : null,
    write: async (v: T | Promise<T>) => {
      const newV = await v;
      await redis.send("SET", [
        key,
        JSON.stringify(newV),
        "EX",
        String(seconds),
      ]);
      return newV;
    },
  };
};

const HOUR = 3_600;

export const cache = {
  PERMISSIONS: (identity: string) =>
    store<
      Awaited<ReturnType<typeof permissionGrantDAO.getUserGrantWithPermissions>>
    >(HOUR, `${identity}:PERMISSIONS`),
  LOG_PIPELINE: async (publicKey: string) =>
    store<{
      app: { projectId: string; id: string };
      pipeline: Pipeline;
    }>(
      HOUR,
      `LOG_PIPELINES:${(await redis.get(`LOG_PIPELINE_GENERATION:${publicKey}`)) ?? "0"}:${publicKey}`,
    ),
} as const;

export async function invalidateLogPipeline(publicKey: string): Promise<void> {
  const key = `LOG_PIPELINE_GENERATION:${publicKey}`;
  await redis.incr(key);
  await redis.expire(key, 2 * HOUR);
}
