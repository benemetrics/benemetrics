import { describe, expect, it, spyOn } from "bun:test";
import { connectionDAO, type ConnectionRow } from "db/dao/connections";
import { call, signIn } from "./helpers";

const id = "2f1c7d1e-0000-7000-8000-000000000001";
const row: ConnectionRow = {
  id,
  name: "Linear",
  type: "linear",
  updatedAt: "2026-12-16T10:00:00.000Z",
  secretsConfigured: ["api_key"],
};

describe("connection routes", () => {
  it("refuses everyone who is not an admin", async () => {
    signIn({ groups: ["writers"] });
    const spies = (["create", "list", "update", "delete"] as const).map((name) =>
      spyOn(connectionDAO, name),
    );

    for (const [method, path, body] of [
      ["GET", "/api/settings/connections", undefined],
      ["POST", "/api/settings/connections", { name: "Linear", apiKey: "k" }],
      ["PATCH", `/api/settings/connections/${id}`, { name: "x" }],
      ["DELETE", `/api/settings/connections/${id}`, undefined],
    ] as const)
      expect((await call(method, path, body)).status).toBe(403);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("creates a connection and never echoes the key", async () => {
    signIn({ groups: ["admin"] });
    const create = spyOn(connectionDAO, "create").mockResolvedValue(row);

    const response = await call("POST", "/api/settings/connections", {
      name: "Linear",
      apiKey: "lin_api_x",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(row);
    expect(create).toHaveBeenCalledWith({ name: "Linear", apiKey: "lin_api_x" });
  });

  it("answers 409 when a Linear connection exists", async () => {
    signIn({ groups: ["admin"] });
    spyOn(connectionDAO, "create").mockResolvedValue(undefined);

    const response = await call("POST", "/api/settings/connections", {
      name: "Linear",
      apiKey: "k",
    });

    expect(response.status).toBe(409);
  });

  it("rejects an empty name or key, and a missing key (400)", async () => {
    signIn({ groups: ["admin"] });
    const create = spyOn(connectionDAO, "create");

    for (const body of [
      { name: "", apiKey: "k" },
      { name: "n", apiKey: "" },
      { name: "n" },
    ])
      expect((await call("POST", "/api/settings/connections", body)).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("trims the key, and rejects one that is only whitespace (400)", async () => {
    signIn({ groups: ["admin"] });
    const create = spyOn(connectionDAO, "create").mockResolvedValue(row);
    const update = spyOn(connectionDAO, "update").mockResolvedValue(row);

    await call("POST", "/api/settings/connections", { name: "Linear", apiKey: " lin_api_x\n" });
    expect(create).toHaveBeenCalledWith({ name: "Linear", apiKey: "lin_api_x" });

    await call("PATCH", `/api/settings/connections/${id}`, { apiKey: "\tnew \n" });
    expect(update).toHaveBeenCalledWith(id, { apiKey: "new" });

    for (const apiKey of ["  ", "\n"]) {
      expect(
        (await call("POST", "/api/settings/connections", { name: "Linear", apiKey })).status,
      ).toBe(400);
      expect(
        (await call("PATCH", `/api/settings/connections/${id}`, { apiKey })).status,
      ).toBe(400);
    }
  });

  it("patches the name and the key, 404 for an unknown id, 400 for a bad id", async () => {
    signIn({ groups: ["admin"] });
    const update = spyOn(connectionDAO, "update").mockResolvedValueOnce(row);

    const patched = await call("PATCH", `/api/settings/connections/${id}`, {
      name: "Ops",
      apiKey: "new",
    });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toEqual(row);
    expect(update).toHaveBeenCalledWith(id, { name: "Ops", apiKey: "new" });

    update.mockResolvedValueOnce(undefined);
    expect(
      (await call("PATCH", `/api/settings/connections/${id}`, { name: "x" })).status,
    ).toBe(404);
    expect(
      (await call("PATCH", "/api/settings/connections/nope", { name: "x" })).status,
    ).toBe(400);
  });

  it("deletes with 200 whether or not it existed", async () => {
    signIn({ groups: ["admin"] });
    const remove = spyOn(connectionDAO, "delete").mockResolvedValue(undefined);

    for (let i = 0; i < 2; i++) {
      const response = await call("DELETE", `/api/settings/connections/${id}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
    }
    expect(remove).toHaveBeenCalledWith(id);
  });

  it("lists with the cursor and limit", async () => {
    signIn({ groups: ["admin"] });
    const list = spyOn(connectionDAO, "list").mockResolvedValue([row]);

    const response = await call("GET", `/api/settings/connections?cursor=${id}&limit=5`);

    expect(await response.json()).toEqual([row]);
    expect(list).toHaveBeenCalledWith(id, 5);
  });
});
