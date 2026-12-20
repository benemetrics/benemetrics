import { describe, expect, it, spyOn } from "bun:test";
import { aiConnectionDAO } from "db/dao/ai/connection";
import { call, signIn } from "./helpers";

const path = "/api/settings/ai";
const admin = () => signIn({ groups: [process.env.OIDC_ADMIN_GROUP ?? "admin"] });
const saved = { baseUrl: "https://ai.test/v1", model: "m", keyConfigured: true };

describe("AI connection routes", () => {
  it("answers empty values until a connection is saved, and the saved one without its key", async () => {
    admin();
    const find = spyOn(aiConnectionDAO, "find").mockResolvedValue(undefined);
    expect(await (await call("GET", path)).json()).toEqual({ baseUrl: "", model: "", keyConfigured: false });
    find.mockResolvedValue(saved);
    expect(await (await call("GET", path)).json()).toEqual(saved);
  });

  it("saves the connection and answers it", async () => {
    admin();
    const set = spyOn(aiConnectionDAO, "set").mockResolvedValue(saved);
    const body = { baseUrl: "https://ai.test/v1", model: " m ", apiKey: "k" };
    const response = await call("PUT", path, body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(saved);
    expect(set).toHaveBeenCalledWith({ baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" });
  });

  it("trims the base URL before saving it", async () => {
    admin();
    const set = spyOn(aiConnectionDAO, "set").mockResolvedValue(saved);
    await call("PUT", path, { baseUrl: "  https://ai.test/v1 ", model: "m" });
    expect(set).toHaveBeenCalledWith({ baseUrl: "https://ai.test/v1", model: "m" });
  });

  it("leaves the key out of the write when none is sent", async () => {
    admin();
    const set = spyOn(aiConnectionDAO, "set").mockResolvedValue(saved);
    await call("PUT", path, { baseUrl: "http://localhost:11434/v1", model: "m" });
    expect(set).toHaveBeenCalledWith({ baseUrl: "http://localhost:11434/v1", model: "m" });
  });

  it("rejects a bad connection (400) without writing", async () => {
    admin();
    const set = spyOn(aiConnectionDAO, "set");
    for (const body of [
      { baseUrl: "", model: "m" },
      { baseUrl: "not a url", model: "m" },
      { baseUrl: "ftp://ai.test", model: "m" },
      { baseUrl: "https://ai.test", model: "  " },
      { baseUrl: "https://ai.test", model: "m", extra: true },
      { baseUrl: "https://ai.test" },
    ])
      expect((await call("PUT", path, body)).status).toBe(400);
    expect(set).not.toHaveBeenCalled();
  });

  it("deletes the connection, and deleting nothing still answers 200", async () => {
    admin();
    const remove = spyOn(aiConnectionDAO, "delete").mockResolvedValue();
    for (let i = 0; i < 2; i++) expect((await call("DELETE", path)).status).toBe(200);
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("is admin only (403) for every method", async () => {
    signIn({ groups: ["team"] });
    const set = spyOn(aiConnectionDAO, "set");
    const find = spyOn(aiConnectionDAO, "find");
    for (const method of ["GET", "PUT", "DELETE"])
      expect((await call(method, path, method === "PUT" ? { baseUrl: "https://a.test", model: "m" } : undefined)).status).toBe(403);
    expect(set).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
  });
});
