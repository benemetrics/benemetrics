// The versioned cache (backend/cache.ts) against a real Valkey.
import { describe, it, expect } from "bun:test";
import { redis } from "bun";
import { cached, forget, version } from "../cache";

describe("Versioned cache", () => {
  it("serves a filled value until the root is forgotten", async () => {
    const root = `test:${crypto.randomUUID()}`;
    await cached(root, { value: async () => "first" });
    expect((await cached(root, { value: async () => "second" })).value).toBe(
      "first",
    );
    await forget(root);
    expect((await cached(root, { value: async () => "second" })).value).toBe(
      "second",
    );
  });

  it("keeps a slow reader's stale fill out of the new version", async () => {
    const root = `test:${crypto.randomUUID()}`;
    // The reader misses, then the writer commits and forgets before the
    // reader's fill lands.
    const slow = cached(root, {
      value: async () => {
        await forget(root);
        return "stale";
      },
    });
    expect((await slow).value).toBe("stale");
    expect((await cached(root, { value: async () => "fresh" })).value).toBe(
      "fresh",
    );
  });

  it("never caches a miss", async () => {
    const root = `test:${crypto.randomUUID()}`;
    let loads = 0;
    const load = async () => {
      loads += 1;
      return undefined;
    };
    expect(await cached(root, { value: load })).toEqual({ value: null });
    await cached(root, { value: load });
    expect(loads).toBe(2);
    expect(await redis.get(`${root}:${await version(root)}:value`)).toBeNull();
  });
});
