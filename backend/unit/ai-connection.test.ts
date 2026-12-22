import { afterEach, describe, expect, it, spyOn, mock } from "bun:test";
import { aiConnectionDAO } from "db/dao/ai/connection";
import { appDAO } from "db/dao/apps";
import { catalog } from "../models-dev";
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

  it("saves the connection and answers it, trimming the base URL and leaving the key out of the write when none is sent", async () => {
    {
      admin();
      const set = spyOn(aiConnectionDAO, "set").mockResolvedValue(saved);
      const body = { baseUrl: "https://ai.test/v1", model: " m ", apiKey: "k" };
      const response = await call("PUT", path, body);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(saved);
      expect(set).toHaveBeenCalledWith({ baseUrl: "https://ai.test/v1", model: "m", apiKey: "k" });
    }
    {
      mock.clearAllMocks();
      admin();
      const set = spyOn(aiConnectionDAO, "set").mockResolvedValue(saved);
      await call("PUT", path, { baseUrl: "  https://ai.test/v1 ", model: "m" });
      expect(set).toHaveBeenCalledWith({ baseUrl: "https://ai.test/v1", model: "m" });
    }
    {
      mock.clearAllMocks();
      admin();
      const set = spyOn(aiConnectionDAO, "set").mockResolvedValue(saved);
      await call("PUT", path, { baseUrl: "http://localhost:11434/v1", model: "m" });
      expect(set).toHaveBeenCalledWith({ baseUrl: "http://localhost:11434/v1", model: "m" });
    }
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

  it("deletes the connection, deleting nothing still answers 200, and is admin only (403) for every method", async () => {
    {
      admin();
      const remove = spyOn(aiConnectionDAO, "delete").mockResolvedValue();
      for (let i = 0; i < 2; i++) expect((await call("DELETE", path)).status).toBe(200);
      expect(remove).toHaveBeenCalledTimes(2);
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["team"] });
      const set = spyOn(aiConnectionDAO, "set");
      const find = spyOn(aiConnectionDAO, "find");
      for (const method of ["GET", "PUT", "DELETE"])
        expect((await call(method, path, method === "PUT" ? { baseUrl: "https://a.test", model: "m" } : undefined)).status).toBe(403);
      expect(set).not.toHaveBeenCalled();
      expect(find).not.toHaveBeenCalled();
    }
  });
});

describe("AI tracking route", () => {
  afterEach(() => {
    delete process.env.SENTRY_DSN_AI;
  });

  it("names the app the AI DSN sends its calls to", async () => {
    admin();
    process.env.SENTRY_DSN_AI = `http://${"a".repeat(32)}@bm.test/1`;
    const find = spyOn(appDAO, "findByPublicKey").mockResolvedValue({ id: "app-1", projectId: "project-1" } as never);
    expect(await (await call("GET", `${path}/tracking`)).json()).toEqual({ projectId: "project-1", appId: "app-1" });
    expect(find).toHaveBeenCalledWith("a".repeat(32));
  });

  it("answers 404 without an AI DSN, with one that names no app, and 403 to a member", async () => {
    admin();
    expect((await call("GET", `${path}/tracking`)).status).toBe(404);
    process.env.SENTRY_DSN_AI = `http://${"a".repeat(32)}@bm.test/1`;
    spyOn(appDAO, "findByPublicKey").mockResolvedValue(undefined);
    expect((await call("GET", `${path}/tracking`)).status).toBe(404);
    signIn();
    expect((await call("GET", `${path}/tracking`)).status).toBe(403);
  });

  describe("model catalog", () => {
    const openai = { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1" };

    it("lists the providers and the priced models of one provider, for an admin only", async () => {
      const providers = spyOn(catalog, "providers").mockResolvedValue([openai]);
      const models = spyOn(catalog, "models").mockResolvedValue([
        { id: "gpt-4o", inputPerMTok: 2.5, outputPerMTok: 10 },
      ]);
      signIn({ groups: [] });
      expect((await call("GET", `${path}/providers`)).status).toBe(403);
      admin();
      expect(await (await call("GET", `${path}/providers`)).json()).toEqual([openai]);
      expect(await (await call("GET", `${path}/providers/openai/models`)).json()).toEqual([
        { id: "gpt-4o", inputPerMTok: 2.5, outputPerMTok: 10 },
      ]);
      expect(models).toHaveBeenCalledWith("openai");
      providers.mockRestore();
      models.mockRestore();
    });

    it("answers 503 while the catalog cannot be loaded, and 404 for an unknown provider", async () => {
      const providers = spyOn(catalog, "providers").mockResolvedValue(undefined);
      const models = spyOn(catalog, "models").mockResolvedValue(undefined);
      admin();
      expect((await call("GET", `${path}/providers`)).status).toBe(503);
      expect((await call("GET", `${path}/providers/nope/models`)).status).toBe(404);
      providers.mockRestore();
      models.mockRestore();
    });
  });
});
