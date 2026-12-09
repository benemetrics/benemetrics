import { S3Client } from "bun";

// The bucket holds the replays (`replays/<projectId>/<appId>/...`), the
// source map bodies (`sourcemaps/<appId>/<checksum>`) and the source map
// upload chunks (`sourcemaps/chunks/<appId>/<checksum>`, expired by the
// bucket lifecycle, see s3-ttl.ts).
export function objectStore(): S3Client {
  return new S3Client({
    bucket: process.env.S3_BUCKET ?? "benemetrics",
    endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9100",
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "rustfsadmin",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "rustfsadmin",
    region: process.env.S3_REGION ?? "us-east-1",
  });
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
