/**
 * S3 retention: the bucket lifecycle expires the source map upload chunks
 * after a day and the replays with the events TTL. Runs against the test
 * object store; every test leaves the default (1 month) in place.
 */
import { describe, it, expect, afterAll } from "bun:test";
import {
  GetBucketLifecycleConfigurationCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { setBucketTtl } from "../s3-ttl";

const bucket = process.env.S3_BUCKET!;

const rules = async () =>
  (
    await new S3Client({
      endpoint: process.env.S3_ENDPOINT,
      region: process.env.S3_REGION,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID!,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
      },
      forcePathStyle: true,
    }).send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }))
  ).Rules?.map(({ Filter, Expiration }) => ({
    prefix: Filter?.Prefix,
    days: Expiration?.Days,
  }));

afterAll(async () => {
  await setBucketTtl(1, "month");
});

describe("setBucketTtl", () => {
  it("maps each unit to lifecycle days, for the replays only", async () => {
    for (const [unit, days] of [
      ["day", 2],
      ["week", 14],
      ["month", 60],
      ["year", 730],
    ] as const) {
      expect(await setBucketTtl(2, unit)).toEqual({
        bucket,
        ttlDays: days,
        error: null,
      });
    }
    expect(await rules()).toEqual([
      { prefix: "sourcemaps/chunks/", days: 1 },
      { prefix: "replays/", days: 730 },
    ]);
  });

  it("keeps only the chunk rule for a zero amount, even twice", async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await setBucketTtl(0, "day")).toEqual({
        bucket,
        ttlDays: null,
        error: null,
      });
    }
    expect(await rules()).toEqual([{ prefix: "sourcemaps/chunks/", days: 1 }]);
  });

  it("reports a failure without a TTL", async () => {
    const previous = process.env.S3_BUCKET;
    process.env.S3_BUCKET = `missing-${crypto.randomUUID()}`;
    const result = await setBucketTtl(1, "day").finally(() => {
      process.env.S3_BUCKET = previous;
    });
    expect(result.ttlDays).toBeNull();
    expect(result.error).toBeString();
  });
});
