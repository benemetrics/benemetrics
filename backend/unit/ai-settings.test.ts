import { describe, expect, it, spyOn } from "bun:test";
import { appAiSettingsDAO } from "db/dao/ai/settings";
import { scopeDAO } from "db/dao/permissions/scope";
import { call, signIn } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const projectId = "0190f5a0-0000-7000-8000-000000000001";
const path = `/api/apps/${appId}/ai-settings`;
const reach = (writable = true, admin = writable) => {
  signIn({ groups: admin ? [process.env.OIDC_ADMIN_GROUP ?? "admin"] : [] });
  spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable });
};
const source = { sendSource: true };
const saved = { dailyLimit: 10, autoMinRate: 1.5, ...source };

describe("app AI settings routes", () => {
  it("answers the app's settings", async () => {
    reach();
    const find = spyOn(appAiSettingsDAO, "find").mockResolvedValue(saved);
    const response = await call("GET", path);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(saved);
    expect(find).toHaveBeenCalledWith(appId);
  });

  it("saves the settings and answers them", async () => {
    reach();
    const set = spyOn(appAiSettingsDAO, "set").mockResolvedValue(saved);
    const response = await call("PUT", path, saved);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(saved);
    expect(set).toHaveBeenCalledWith(appId, saved);
  });

  it("saves a limit alone and both values cleared", async () => {
    reach();
    const set = spyOn(appAiSettingsDAO, "set").mockImplementation(
      async (_, settings) => settings,
    );
    for (const body of [
      { dailyLimit: 3, autoMinRate: null, ...source },
      { dailyLimit: null, autoMinRate: null, ...source },
    ])
      expect((await call("PUT", path, body)).status).toBe(200);
    expect(set).toHaveBeenCalledTimes(2);
  });

  it("rejects bad settings (400) without writing", async () => {
    reach();
    const set = spyOn(appAiSettingsDAO, "set");
    for (const body of [
      { ...source, dailyLimit: null, autoMinRate: 1 },
      { ...source, dailyLimit: 0, autoMinRate: null },
      { ...source, dailyLimit: 1.5, autoMinRate: null },
      { ...source, dailyLimit: 5, autoMinRate: 0 },
      { ...source, dailyLimit: 5, autoMinRate: -1 },
      { ...source, dailyLimit: 5, autoMinRate: null, extra: true },
      { dailyLimit: 5, autoMinRate: null },
      { ...source, dailyLimit: 5, autoMinRate: null, sendSource: "yes" },
    ])
      expect((await call("PUT", path, body)).status).toBe(400);
    expect(set).not.toHaveBeenCalled();
  });

  it("saves sendSource and answers it", async () => {
    reach();
    const body = { ...saved, sendSource: false };
    const set = spyOn(appAiSettingsDAO, "set").mockResolvedValue(body);
    const response = await call("PUT", path, body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(body);
    expect(set).toHaveBeenCalledWith(appId, body);
  });

  it("no longer takes the repository, which belongs to the app (400)", async () => {
    reach();
    const set = spyOn(appAiSettingsDAO, "set");
    expect((await call("PUT", path, { ...saved, repoUrl: null, repoBranch: null })).status).toBe(400);
    expect(set).not.toHaveBeenCalled();
  });

  it("refuses a save without write access (403)", async () => {
    reach(false);
    const set = spyOn(appAiSettingsDAO, "set");
    expect((await call("PUT", path, saved)).status).toBe(403);
    expect(set).not.toHaveBeenCalled();
  });

  it("lets a project writer read settings but reserves changes for admins", async () => {
    reach(true, false);
    spyOn(appAiSettingsDAO, "find").mockResolvedValue(saved);
    const set = spyOn(appAiSettingsDAO, "set").mockResolvedValue(saved);
    expect((await call("GET", path)).status).toBe(200);
    expect((await call("PUT", path, saved)).status).toBe(403);
    expect(set).not.toHaveBeenCalled();
  });

  it("answers 404 when the app is gone", async () => {
    reach();
    spyOn(appAiSettingsDAO, "set").mockResolvedValue(undefined);
    expect((await call("PUT", path, saved)).status).toBe(404);
  });
});
