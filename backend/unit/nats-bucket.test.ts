import { describe, expect, it, mock } from "bun:test";
import { Bucket, NatsPayloadTooLargeError, NatsPublishError } from "../nats-bucket";

describe("NATS batches", () => {
  it("shares the batch promise and resolves it only after the publish acknowledgement", async () => {
    const ack = Promise.withResolvers<void>();
    const published: Array<[string, string]> = [];
    const bucket = new Bucket(async (subject, payload) => {
      published.push([subject, payload]);
      await ack.promise;
    });
    try {
      const first = bucket.push("events", { id: 1 });
      const second = bucket.push("events", [{ id: 2 }, { id: 3 }]);
      expect(first).toBe(second);
      let settled = false;
      void first.then(() => { settled = true; });
      await Bun.sleep(150);
      expect(published).toEqual([["events", '{"id":1}\n{"id":2}\n{"id":3}\n']]);
      expect(settled).toBe(false);
      ack.resolve();
      await first;
      expect(settled).toBe(true);
    } finally {
      ack.resolve();
      await bucket.stop();
    }
  });

  it("publishes what it holds every 20 ms", async () => {
    const published: string[] = [];
    const bucket = new Bucket(async (_subject, payload) => { published.push(payload); });
    try {
      void bucket.push("events", { id: 1 });
      await Bun.sleep(60);
      expect(published).toEqual(['{"id":1}\n']);
    } finally {
      await bucket.stop();
    }
  });

  it("rejects all callers of a failed batch without dropping other subjects", async () => {
    const bucket = new Bucket(async (subject) => {
      if (subject === "bad") throw new Error("NATS down");
    });
    try {
      const failed = bucket.push("bad", { id: 1 });
      const same = bucket.push("bad", { id: 2 });
      const other = bucket.push("good", { id: 3 });
      expect(failed).toBe(same);
      const results = await Promise.allSettled([failed, same, other]);
      expect(results[0]).toMatchObject({ status: "rejected", reason: expect.any(NatsPublishError) });
      expect(results[1]).toMatchObject({ status: "rejected", reason: expect.any(NatsPublishError) });
      expect(results[2]).toEqual({ status: "fulfilled", value: undefined });
    } finally {
      await bucket.stop();
    }
  });

  it("splits a batch at the broker byte limit, rejecting an oversized row alone, packing at most 64 KiB per message, or up to the limit when raised", async () => {
    {
      const sent: string[] = [];
      const bucket = new Bucket(async (_subject, payload) => { sent.push(payload); }, () => 12);
      try {
        const first = bucket.push("events", { v: "é" });
        const second = bucket.push("events", { v: "a" });
        await expect(bucket.push("events", { v: "too long" })).rejects.toBeInstanceOf(NatsPayloadTooLargeError);
        expect(first).toBe(second);
        await first;
        expect(sent).toEqual(['{"v":"é"}\n', '{"v":"a"}\n']);
      } finally {
        await bucket.stop();
      }
    }
    {
      mock.clearAllMocks();
      const sent: string[] = [];
      const bucket = new Bucket(async (_subject, payload) => { sent.push(payload); }, () => 1_048_576);
      try {
        const small = { v: "a".repeat(1000) };
        const large = { v: "b".repeat(100_000) };
        await bucket.push("events", [...Array.from({ length: 100 }, () => small), large, small]);
        expect(sent.every((payload) => payload === `${JSON.stringify(large)}\n` || Buffer.byteLength(payload) <= 65_536)).toBe(true);
        expect(sent).toContain(`${JSON.stringify(large)}\n`);
        expect(sent.join("").split("\n").length - 1).toBe(102);
      } finally {
        await bucket.stop();
      }
    }
    {
      mock.clearAllMocks();
      const sent: string[] = [];
      const bucket = new Bucket(async (_subject, payload) => { sent.push(payload); }, () => 1_048_576, 1_048_576);
      try {
        await bucket.push("events", Array.from({ length: 100 }, () => ({ v: "a".repeat(1000) })));
        expect(sent).toHaveLength(1);
        expect(Buffer.byteLength(sent[0]!)).toBeGreaterThan(65_536);
      } finally {
        await bucket.stop();
      }
    }
  });

  it("rejects the batch if a later split publish fails", async () => {
    let calls = 0;
    const bucket = new Bucket(async () => {
      if (++calls === 2) throw new Error("NATS down");
    }, () => 12);
    try {
      const first = bucket.push("events", { v: "a" });
      const second = bucket.push("events", { v: "b" });
      const results = await Promise.allSettled([first, second]);
      expect(calls).toBe(2);
      expect(results).toEqual([
        { status: "rejected", reason: expect.any(NatsPublishError) },
        { status: "rejected", reason: expect.any(NatsPublishError) },
      ]);
    } finally {
      await bucket.stop();
    }
  });

  it("flushes queued messages on stop and rejects later pushes", async () => {
    const ack = Promise.withResolvers<void>();
    const bucket = new Bucket(() => ack.promise);
    const pending = bucket.push("events", { id: 1 });
    const stopped = bucket.stop();
    let completed = false;
    void stopped.then(() => { completed = true; });
    await Promise.resolve();
    expect(completed).toBe(false);
    ack.resolve();
    await Promise.all([pending, stopped]);
    await expect(bucket.push("events", {})).rejects.toBeInstanceOf(NatsPublishError);
  });
});
