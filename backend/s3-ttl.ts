import {
  PutBucketLifecycleConfigurationCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { s3Credentials } from "./s3-credentials";

// A second S3 client, purpose-built for bucket lifecycle (TTL) management.
// The object-store client (`objectStore` in object-store.ts, bun's S3Client)
// handles object reads/writes; the AWS SDK client here is used only for
// bucket lifecycle configuration — bun's client exposes no lifecycle API.
const s3Ttl = new S3Client({
  endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9100",
  region: process.env.S3_REGION ?? "us-east-1",
  credentials: s3Credentials,
  // Bun-compatible / RustFS / MinIO endpoints are not AWS; path-style is
  // required so the bucket is addressed in the URL path, not as a subdomain.
  forcePathStyle: true,
});

/**
 * The bucket lifecycle, which replaces the whole configuration: the source
 * map upload chunks always expire after a day (S3's shortest), and the
 * replays follow the events TTL (none for a zero amount). Source map bodies
 * never expire: they go with their app.
 */
export async function setBucketTtl(
  amount: number,
  unit: "day" | "week" | "month" | "year",
): Promise<{
  bucket: string;
  ttlDays: number | null;
  error: string | null;
}> {
  const bucket = process.env.S3_BUCKET ?? "benemetrics";
  const days = amount * { day: 1, week: 7, month: 30, year: 365 }[unit];
  try {
    await s3Ttl.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: bucket,
        LifecycleConfiguration: {
          Rules: [
            {
              ID: "benemetrics-source-map-chunks",
              Status: "Enabled",
              Filter: { Prefix: "sourcemaps/chunks/" },
              Expiration: { Days: 1 },
            },
            ...(days > 0
              ? [
                  {
                    ID: "benemetrics-retention",
                    Status: "Enabled" as const,
                    Filter: { Prefix: "replays/" },
                    Expiration: { Days: days },
                  },
                ]
              : []),
          ],
        },
      }),
    );
    return { bucket, ttlDays: days > 0 ? days : null, error: null };
  } catch (err: any) {
    if (
      err?.name === "AccessDenied" ||
      err?.Code === "AccessDenied" ||
      err?.$metadata?.httpStatusCode === 403
    ) {
      return {
        bucket,
        ttlDays: null,
        error:
          "The S3 access keys do not have permission to change the S3 bucket TTL " +
          "(lifecycle configuration). Update S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY " +
          "with s3:PutBucketLifecycleConfiguration and s3:GetBucketLifecycleConfiguration.",
      };
    }
    return {
      bucket,
      ttlDays: null,
      error: err?.message ?? "Failed to set the S3 bucket TTL.",
    };
  }
}

export async function setBucketTtlWhenReady(
  retention: () => Promise<{
    amount: number;
    unit: "day" | "week" | "month" | "year";
  }>,
  { attempts = 60, delayMs = 5_000 } = {},
) {
  for (let attempt = 1; ; attempt++) {
    const { amount, unit } = await retention();
    const result = await setBucketTtl(amount, unit);
    if (!result.error || attempt >= attempts) return result;
    await Bun.sleep(delayMs);
  }
}
