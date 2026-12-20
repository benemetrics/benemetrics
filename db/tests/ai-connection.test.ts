import { beforeEach, describe, expect, it } from "bun:test";
import { db } from "db";
import { aiConnectionDAO } from "db/dao/ai/connection";
import { aiConnection } from "db/schema/ai";

beforeEach(async () => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  await db.delete(aiConnection);
});

const saved = { baseUrl: "https://ai.test/v1", model: "m" };

describe("aiConnectionDAO", () => {
  it("finds nothing until a connection is saved", async () => {
    expect(await aiConnectionDAO.find()).toBeUndefined();
    expect(await aiConnectionDAO.findWithKey()).toBeUndefined();
  });

  it("saves the connection, repeats without change, and replaces it", async () => {
    expect(await aiConnectionDAO.set(saved)).toEqual({ ...saved, keyConfigured: false });
    expect(await aiConnectionDAO.set(saved)).toEqual({ ...saved, keyConfigured: false });
    expect(await aiConnectionDAO.set({ baseUrl: "https://other.test", model: "n" })).toEqual({
      baseUrl: "https://other.test",
      model: "n",
      keyConfigured: false,
    });
    expect(await db.select().from(aiConnection)).toHaveLength(1);
  });

  it("seals the key, never returns it from find, and opens it for a completion", async () => {
    expect(await aiConnectionDAO.set({ ...saved, apiKey: "sk-secret" })).toEqual({
      ...saved,
      keyConfigured: true,
    });
    const [row] = await db.select().from(aiConnection);
    expect(row!.apiKey).not.toContain("sk-secret");
    expect(JSON.stringify(await aiConnectionDAO.find())).not.toContain("sk-secret");
    expect(await aiConnectionDAO.findWithKey()).toEqual({ ...saved, apiKey: "sk-secret" });
  });

  it("keeps the key when none is sent and clears it with an empty one", async () => {
    await aiConnectionDAO.set({ ...saved, apiKey: "sk-secret" });
    expect(await aiConnectionDAO.set({ ...saved, model: "n" })).toEqual({
      baseUrl: saved.baseUrl,
      model: "n",
      keyConfigured: true,
    });
    expect((await aiConnectionDAO.findWithKey())!.apiKey).toBe("sk-secret");
    expect(await aiConnectionDAO.set({ ...saved, apiKey: "" })).toEqual({ ...saved, keyConfigured: false });
    expect((await aiConnectionDAO.findWithKey())!.apiKey).toBeNull();
  });

  it("drops the key when the base URL changes without a new one, so it never reaches another host", async () => {
    await aiConnectionDAO.set({ ...saved, apiKey: "sk-secret" });
    expect(await aiConnectionDAO.set({ baseUrl: "https://other.test/v1", model: "m" })).toEqual({
      baseUrl: "https://other.test/v1",
      model: "m",
      keyConfigured: false,
    });
    expect((await aiConnectionDAO.findWithKey())!.apiKey).toBeNull();
    await aiConnectionDAO.set({ baseUrl: "https://third.test/v1", model: "m", apiKey: "sk-new" });
    expect((await aiConnectionDAO.findWithKey())!.apiKey).toBe("sk-new");
  });

  it("deletes the connection, and deleting nothing is fine", async () => {
    await aiConnectionDAO.set(saved);
    await aiConnectionDAO.delete();
    await aiConnectionDAO.delete();
    expect(await aiConnectionDAO.find()).toBeUndefined();
  });
});
