// The bucket lifecycle setBucketTtl writes: the source map upload chunks
// expire after a day, the replays with the events TTL.
import {
  describe, it, expect, spyOn,
  mock,
} from "bun:test";
import { PutBucketLifecycleConfigurationCommand, S3Client } from "@aws-sdk/client-s3";
import { setBucketTtl, setBucketTtlWhenReady } from "../s3-ttl";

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
  it("maps each unit to lifecycle days for the replays only, keeping only the chunk rule for a zero amount", async () => {
    {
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
    }
    {
      mock.clearAllMocks();
      const rules = sent();
      expect(await setBucketTtl(0, "day")).toEqual({
        bucket,
        ttlDays: null,
        error: null,
      });
      expect(rules()).toEqual([[{ prefix: "sourcemaps/chunks/", days: 1 }]]);
    }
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

describe("setBucketTtlWhenReady", () => {
  const missing = Object.assign(
    new Error("The specified bucket does not exist"),
    { name: "NoSuchBucket" },
  );

  it("tries again until the bucket exists and gives up after its attempts, reporting the last failure", async () => {
    {
      const send = spyOn(S3Client.prototype, "send")
        .mockRejectedValueOnce(missing as never)
        .mockRejectedValueOnce(missing as never)
        .mockResolvedValue({} as never);
      expect(
        await setBucketTtlWhenReady(async () => ({ amount: 1, unit: "day" }), {
          delayMs: 1,
        }),
      ).toEqual({
        bucket,
        ttlDays: 1,
        error: null,
      });
      expect(send).toHaveBeenCalledTimes(3);
    }
    {
      mock.clearAllMocks();
      const send = spyOn(S3Client.prototype, "send").mockRejectedValue(
        missing as never,
      );
      const result = await setBucketTtlWhenReady(
        async () => ({ amount: 1, unit: "day" }),
        { attempts: 4, delayMs: 1 },
      );
      expect(result.error).toBe("The specified bucket does not exist");
      expect(send).toHaveBeenCalledTimes(4);
    }
  });

  it("applies the retention as it is when the bucket appears, not as it was at boot", async () => {
    const rules = (() => {
      const send = spyOn(S3Client.prototype, "send")
        .mockRejectedValueOnce(missing as never)
        .mockResolvedValue({} as never);
      return () =>
        send.mock.calls.map(
          ([command]) =>
            (command as PutBucketLifecycleConfigurationCommand).input
              .LifecycleConfiguration!.Rules!.at(-1)!.Expiration?.Days,
        );
    })();
    const retention = [
      { amount: 30, unit: "day" as const },
      { amount: 7, unit: "day" as const },
    ];
    let reads = 0;
    const result = await setBucketTtlWhenReady(
      async () => retention[Math.min(reads++, 1)]!,
      { delayMs: 1 },
    );
    expect(result.ttlDays).toBe(7);
    expect(rules()).toEqual([30, 7]);
  });
});
