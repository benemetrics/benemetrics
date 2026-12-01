import {
  DeleteBucketLifecycleCommand,
  PutBucketLifecycleConfigurationCommand,
  S3Client,
} from "@aws-sdk/client-s3";

// A second S3 client, purpose-built for bucket lifecycle (TTL) management.
// The object-store client (`objectStore` in domain/ingest.ts, bun's S3Client) handles
// object reads/writes; the AWS SDK client here is used only for bucket
// lifecycle configuration — bun's client exposes no lifecycle API.
const s3Ttl = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
  },
  // Bun-compatible / RustFS / MinIO endpoints are not AWS; path-style is
  // required so the bucket is addressed in the URL path, not as a subdomain.
  forcePathStyle: true,
});

export async function setBucketTtl(
  amount: number,
  unit: "day" | "week" | "month" | "year",
): Promise<{
  bucket: string | null;
  ttlDays: number | null;
  error: string | null;
}> {
  if (!process.env.S3_BUCKET) {
    return { bucket: null, ttlDays: null, error: null };
  }
  const days = amount * { day: 1, week: 7, month: 30, year: 365 }[unit];
  try {
    if (days <= 0) {
      // Remove the retention rule. PUT with an empty rule list is rejected
      // by AWS; the bucket lifecycle configuration is deleted instead.
      try {
        await s3Ttl.send(
          new DeleteBucketLifecycleCommand({
            Bucket: process.env.S3_BUCKET,
          }),
        );
      } catch (err: any) {
        if (
          err?.name !== "NoSuchLifecycleConfiguration" &&
          err?.Code !== "NoSuchLifecycleConfiguration"
        ) {
          throw err;
        }
      }
      return { bucket: process.env.S3_BUCKET, ttlDays: null, error: null };
    }
    await s3Ttl.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: process.env.S3_BUCKET,
        LifecycleConfiguration: {
          Rules: [
            {
              ID: "benemetrics-retention",
              Status: "Enabled",
              Filter: { Prefix: "" },
              Expiration: { Days: days },
            },
          ],
        },
      }),
    );
    return { bucket: process.env.S3_BUCKET, ttlDays: days, error: null };
  } catch (err: any) {
    if (
      err?.name === "AccessDenied" ||
      err?.Code === "AccessDenied" ||
      err?.$metadata?.httpStatusCode === 403
    ) {
      return {
        bucket: process.env.S3_BUCKET,
        ttlDays: null,
        error:
          "The S3 access keys do not have permission to change the S3 bucket TTL " +
          "(lifecycle configuration). Update S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY " +
          "with s3:PutBucketLifecycleConfiguration and s3:GetBucketLifecycleConfiguration.",
      };
    }
    return {
      bucket: process.env.S3_BUCKET,
      ttlDays: null,
      error: err?.message ?? "Failed to set the S3 bucket TTL.",
    };
  }
}
