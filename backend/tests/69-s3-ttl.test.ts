/**
 * S3 retention: the bucket lifecycle follows the events TTL. Runs against
 * the test object store; every test leaves the default (1 month) in place.
 */
import { describe, it, expect, afterAll } from "bun:test";
import { setBucketTtl } from "../s3-ttl";

const bucket = process.env.S3_BUCKET!;

function withBucket<T>(name: string | undefined, run: () => Promise<T>) {
  const previous = process.env.S3_BUCKET;
  if (name === undefined) delete process.env.S3_BUCKET;
  else process.env.S3_BUCKET = name;
  return run().finally(() => {
    process.env.S3_BUCKET = previous;
  });
}

afterAll(async () => {
  await setBucketTtl(1, "month");
});

describe("setBucketTtl", () => {
  it("no-ops when no bucket is configured", async () => {
    expect(await withBucket(undefined, () => setBucketTtl(1, "day"))).toEqual({
      bucket: null,
      ttlDays: null,
      error: null,
    });
  });

  it("maps each unit to lifecycle days", async () => {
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
  });

  it("removes the lifecycle rule for a zero amount, even twice", async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await setBucketTtl(0, "day")).toEqual({
        bucket,
        ttlDays: null,
        error: null,
      });
    }
  });

  it("reports a failure without a TTL", async () => {
    const result = await withBucket(`missing-${crypto.randomUUID()}`, () =>
      setBucketTtl(1, "day"),
    );
    expect(result.ttlDays).toBeNull();
    expect(result.error).toBeString();
  });
});
