import { S3Client } from "bun";
import { observability } from "./observability";
import { s3Credentials } from "./s3-credentials";

function traceObjects<T extends object>(target: T): T {
  return new Proxy(target, {
    get(object, property) {
      const value = Reflect.get(object, property, object);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const result = value.apply(object, args);
        if (result instanceof Promise)
          return observability.span(
            { name: `S3 ${String(property)}`, op: "storage", attributes: { "storage.system": "s3" } },
            () => result,
          );
        return property === "file" ? traceObjects(result) : result;
      };
    },
  });
}

// The bucket holds the replays (`replays/<projectId>/<appId>/...`), the
// source map bodies (`sourcemaps/<appId>/<checksum>`) and the source map
// upload chunks (`sourcemaps/chunks/<appId>/<checksum>`, expired by the
// bucket lifecycle, see s3-ttl.ts).
export function objectStore(): S3Client {
  const client = new S3Client({
    bucket: process.env.S3_BUCKET ?? "benemetrics",
    endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9100",
    ...s3Credentials,
    region: process.env.S3_REGION ?? "us-east-1",
  });
  return observability.enabled ? traceObjects(client) : client;
}

/** Deletes every object under the prefix, 1000 at a time. */
export async function deleteObjects(prefix: string): Promise<void> {
  const store = objectStore();
  for (;;) {
    const page = await store.list({ prefix, maxKeys: 1000 });
    const keys = (page.contents ?? []).map((entry) => entry.key);
    if (keys.length === 0) return;
    await Promise.all(keys.map((key) => store.delete(key)));
  }
}
