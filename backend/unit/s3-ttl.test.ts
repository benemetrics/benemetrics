// The bucket lifecycle setBucketTtl writes: the source map upload chunks
// expire after a day, the replays with the events TTL.
import { describe, it, expect, spyOn } from "bun:test";
import {
  PutBucketLifecycleConfigurationCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { setBucketTtl } from "../s3-ttl";

const bucket = process.env.S3_BUCKET ?? "benemetrics";

// The rules of each lifecycle sent, as prefix and days.
const sent = () => {
  const send = spyOn(S3Client.prototype, "send").mockResolvedValue({} as never);
  return () =>
    send.mock.calls.map(([command]) =>
      (
        command as PutBucketLifecycleConfigurationCommand
      ).input.LifecycleConfiguration!.Rules!.map(({ Filter, Expiration }) => ({
        prefix: Filter?.Prefix,
        days: Expiration?.Days,
      })),
    );
};

describe("setBucketTtl", () => {
  it("maps each unit to lifecycle days, for the replays only", async () => {
    const rules = sent();
    for (const [unit, days] of [
      ["day", 2],
      ["week", 14],
      ["month", 60],
      ["year", 730],
    ] as const)
      expect(await setBucketTtl(2, unit)).toEqual({
        bucket,
        ttlDays: days,
        error: null,
      });
    expect(rules().at(-1)).toEqual([
      { prefix: "sourcemaps/chunks/", days: 1 },
      { prefix: "replays/", days: 730 },
    ]);
  });

  it("keeps only the chunk rule for a zero amount", async () => {
    const rules = sent();
    expect(await setBucketTtl(0, "day")).toEqual({
      bucket,
      ttlDays: null,
      error: null,
    });
    expect(rules()).toEqual([[{ prefix: "sourcemaps/chunks/", days: 1 }]]);
  });

  it("explains a refused lifecycle, and reports any other failure", async () => {
    const send = spyOn(S3Client.prototype, "send").mockRejectedValue(
      Object.assign(new Error("denied"), { name: "AccessDenied" }) as never,
    );
    const denied = await setBucketTtl(1, "day");
    expect(denied.ttlDays).toBeNull();
    expect(denied.error).toContain("s3:PutBucketLifecycleConfiguration");

    send.mockRejectedValue(new Error("NoSuchBucket") as never);
    const failed = await setBucketTtl(1, "day");
    expect(failed.ttlDays).toBeNull();
    expect(failed.error).toBeString();
  });
});
