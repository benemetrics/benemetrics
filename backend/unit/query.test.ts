import { describe, expect, it, spyOn } from "bun:test";
import { appQueryKeyDAO } from "db/dao/app-query-keys";
import { userSqlDAO, UserSqlError } from "clickhouse";
import * as auth from "../auth";
import * as cache from "../cache";
import { call } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const projectId = "0190f5a0-0000-7000-8000-000000000001";
const token = "bmq_0123456789abcdef0123456789abcdef";
const result = { columns: [{ name: "one", type: "UInt8" }], rows: [{ one: 1 }], truncated: false };
const query = (sql: unknown, authorization: string | null = `ApiKey ${token}`) =>
  call("POST", "/api/query", sql === undefined ? undefined : { sql }, {
    ...(authorization !== null && { authorization }),
  });
const keyed = () => {
  const authenticate = spyOn(appQueryKeyDAO, "authenticate").mockResolvedValue({
    appId,
    projectId,
  });
  const run = spyOn(userSqlDAO, "run").mockResolvedValue(result);
  return { authenticate, run };
};

describe("POST /api/query", () => {
  it("runs the SQL of the key's app and returns its rows", async () => {
    const { authenticate, run } = keyed();

    const response = await query("SELECT 1");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(authenticate).toHaveBeenCalledWith(Bun.SHA256.hash(token, "hex"));
    expect(run).toHaveBeenCalledWith({ projectId, appId }, "SELECT 1");
  });

  it("keeps commas, newlines and unicode in the SQL byte-for-byte", async () => {
    const { run } = keyed();
    const sql = "SELECT 1, 'a,b'\nFROM t WHERE x = 'é' -- ✓";

    await query(sql);

    expect(run).toHaveBeenCalledWith({ projectId, appId }, sql);
  });

  it("a missing, empty or unknown key is 401 and nothing else is called", async () => {
    const { authenticate, run } = keyed();
    for (const authorization of [
      null,
      "ApiKey ",
      `Bearer ${token}`,
      `Basic ${token}`,
      token,
    ])
      expect((await query("SELECT 1", authorization)).status).toBe(401);
    expect(authenticate).not.toHaveBeenCalled();

    authenticate.mockResolvedValue(undefined);
    expect((await query("SELECT 1")).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it("matches the scheme case-insensitively", async () => {
    keyed();
    expect((await query("SELECT 1", `apikey ${token}`)).status).toBe(200);
  });

  it("an invalid body is 400 and run is not called", async () => {
    const { run } = keyed();
    for (const sql of [undefined, "", 5, "x".repeat(8193)])
      expect((await query(sql)).status).toBe(400);
    expect((await call("POST", "/api/query", {}, { authorization: `ApiKey ${token}` })).status).toBe(400);
    expect(run).not.toHaveBeenCalled();

    expect((await query("x".repeat(8192))).status).toBe(200);
  });

  it("a caller error is a 400 with its message; any other error is 500", async () => {
    const { run } = keyed();
    run.mockRejectedValue(new UserSqlError("Syntax error"));
    const bad = await query("SELEC 1");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "Syntax error" });

    run.mockRejectedValue(new Error("down"));
    expect((await query("SELECT 1")).status).toBe(500);
  });

  it("needs no sign-in", async () => {
    keyed();
    const bearerUser = spyOn(auth, "bearerUser");

    expect((await query("SELECT 1")).status).toBe(200);
    expect(bearerUser).not.toHaveBeenCalled();
  });

  it("a cached key skips Postgres", async () => {
    const { authenticate } = keyed();
    spyOn(cache, "cached").mockResolvedValue({ scope: { appId, projectId } });

    expect((await query("SELECT 1")).status).toBe(200);
    expect(authenticate).not.toHaveBeenCalled();
  });
});
