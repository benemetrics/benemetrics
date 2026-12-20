import { describe, expect, it, spyOn } from "bun:test";
import { appQueryKeyDAO } from "db/dao/app-query-keys";
import * as cache from "../cache";
import { call, signIn } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const path = `/api/apps/${appId}/query-key`;
const created = {
  token: "bmq_new",
  tokenPrefix: "bmq_new",
  lastUsedAt: null,
};

describe("admin query key routes", () => {
  it("an admin creates a key and sees only its prefix afterwards", async () => {
    signIn({ groups: ["admin"] });
    spyOn(appQueryKeyDAO, "rotate").mockResolvedValue({
      ...created,
      oldTokenHash: null,
    });
    spyOn(appQueryKeyDAO, "find").mockResolvedValue({
      tokenPrefix: "bmq_new",
      lastUsedAt: null,
    });

    expect(await (await call("POST", `${path}/rotate`)).json()).toEqual(created);
    expect(await (await call("GET", path)).json()).toEqual({
      tokenPrefix: "bmq_new",
      lastUsedAt: null,
    });
  });

  it("GET is 404 without a key and rotate is 404 for an unknown app", async () => {
    signIn({ groups: ["admin"] });
    spyOn(appQueryKeyDAO, "find").mockResolvedValue(undefined);
    spyOn(appQueryKeyDAO, "rotate").mockResolvedValue(undefined);

    expect((await call("GET", path)).status).toBe(404);
    expect((await call("POST", `${path}/rotate`)).status).toBe(404);
  });

  it("DELETE is 200 with a key and 200 without", async () => {
    signIn({ groups: ["admin"] });
    const revoke = spyOn(appQueryKeyDAO, "revoke").mockResolvedValue({
      tokenHash: "gone",
    });

    expect((await call("DELETE", path)).status).toBe(200);
    revoke.mockResolvedValue(undefined);
    expect((await call("DELETE", path)).status).toBe(200);
  });

  it("rotate and revoke retire the old key's cache root", async () => {
    signIn({ groups: ["admin"] });
    const forget = spyOn(cache, "forget");
    const rotate = spyOn(appQueryKeyDAO, "rotate").mockResolvedValue({
      ...created,
      oldTokenHash: null,
    });

    await call("POST", `${path}/rotate`);
    expect(forget).not.toHaveBeenCalled();
    rotate.mockResolvedValue({ ...created, oldTokenHash: "old" });
    await call("POST", `${path}/rotate`);
    expect(forget).toHaveBeenCalledWith(cache.keys.apps.byQueryKey("old"));

    forget.mockClear();
    const revoke = spyOn(appQueryKeyDAO, "revoke").mockResolvedValue(undefined);
    await call("DELETE", path);
    expect(forget).not.toHaveBeenCalled();
    revoke.mockResolvedValue({ tokenHash: "revoked" });
    await call("DELETE", path);
    expect(forget).toHaveBeenCalledWith(cache.keys.apps.byQueryKey("revoked"));
  });

  it("a user who is not an admin gets 403 on all three", async () => {
    signIn({ groups: [] });
    const rotate = spyOn(appQueryKeyDAO, "rotate");
    const find = spyOn(appQueryKeyDAO, "find");
    const revoke = spyOn(appQueryKeyDAO, "revoke");

    expect((await call("GET", path)).status).toBe(403);
    expect((await call("POST", `${path}/rotate`)).status).toBe(403);
    expect((await call("DELETE", path)).status).toBe(403);
    for (const dao of [rotate, find, revoke]) expect(dao).not.toHaveBeenCalled();
  });

  it("a non-uuid appId is 400", async () => {
    signIn({ groups: ["admin"] });
    expect((await call("GET", "/api/apps/nope/query-key")).status).toBe(400);
  });
});
