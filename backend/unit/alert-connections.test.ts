import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { alertConnectionDAO, type AlertConnectionRow } from "db/dao/alerts/connections";
import { call, signIn } from "./helpers";

const id = "2f1c7d1e-0000-7000-8000-000000000001";
const row: AlertConnectionRow = {
  id,
  name: "SMTP",
  type: "email",
  config: { host: "smtp.example.com" },
  secretsConfigured: ["password"],
  updatedAt: "2026-12-17T10:00:00.000Z",
};
const email = { name: "SMTP", type: "email", config: { host: "smtp.example.com" }, secrets: { password: "pw" } };
const base = "/api/settings/alert-connections";

describe("alert connection routes", () => {
  it("refuses everyone who is not an admin", async () => {
    signIn({ groups: ["writers"] });
    const spies = (["create", "list", "update", "delete"] as const).map((name) => spyOn(alertConnectionDAO, name));

    for (const [method, path, body] of [
      ["GET", base, undefined],
      ["POST", base, email],
      ["PATCH", `${base}/${id}`, { type: "email", name: "x" }],
      ["DELETE", `${base}/${id}`, undefined],
    ] as const)
      expect((await call(method, path, body)).status).toBe(403);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("creates a connection from its config and secrets, defaulting both to empty and accepting a Slack webhook alone", async () => {
    {
      signIn({ groups: ["admin"] });
      const create = spyOn(alertConnectionDAO, "create").mockResolvedValue(row);

      const response = await call("POST", base, email);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(row);
      expect(create).toHaveBeenCalledWith(email);
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      const create = spyOn(alertConnectionDAO, "create").mockResolvedValue(row);

      await call("POST", base, { name: "Slack", type: "slack", secrets: { webhookUrl: "https://h" } });

      expect(create).toHaveBeenCalledWith({ name: "Slack", type: "slack", config: {}, secrets: { webhookUrl: "https://h" } });
    }
  });

  it("rejects unknown keys and a connection missing a required one (400)", async () => {
    signIn({ groups: ["admin"] });
    const create = spyOn(alertConnectionDAO, "create");

    for (const body of [
      { ...email, config: { host: "h", foo: "x" } },
      { ...email, secrets: { password: "pw", token: "x" } },
      { name: "SMTP", type: "email", config: { port: 25 }, secrets: {} },
      { name: "Slack", type: "slack" },
      { name: "", type: "email", config: { host: "h" } },
      { name: "x", type: "other" },
    ])
      expect((await call("POST", base, body)).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("patches by type, passing an empty secret through to clear it", async () => {
    signIn({ groups: ["admin"] });
    const update = spyOn(alertConnectionDAO, "update").mockResolvedValue(row);

    const response = await call("PATCH", `${base}/${id}`, { type: "email", name: "Ops", secrets: { password: "" } });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(row);
    expect(update).toHaveBeenCalledWith(id, "email", { name: "Ops", secrets: { password: "" } });
  });

  it("answers 404 for an unknown connection or type, 400 for a bad id, and refuses to clear a required secret or an unknown key on patch (400)", async () => {
    {
      signIn({ groups: ["admin"] });
      spyOn(alertConnectionDAO, "update").mockResolvedValue(undefined);

      expect((await call("PATCH", `${base}/${id}`, { type: "email", name: "x" })).status).toBe(404);
      expect((await call("PATCH", `${base}/nope`, { type: "email", name: "x" })).status).toBe(400);
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      const update = spyOn(alertConnectionDAO, "update").mockResolvedValue(row);

      for (const body of [
        { type: "victorops", secrets: { api_key: "" } },
        { type: "slack", secrets: { token: "" } },
        { type: "email", config: { host: "" } },
        { type: "email", config: { foo: "x" } },
      ])
        expect((await call("PATCH", `${base}/${id}`, body)).status).toBe(400);
      expect(update).not.toHaveBeenCalled();
    }
  });

  it("deletes with 200, and answers 409 while channels use the connection", async () => {
    signIn({ groups: ["admin"] });
    const remove = spyOn(alertConnectionDAO, "delete").mockResolvedValue(undefined);

    expect((await call("DELETE", `${base}/${id}`)).status).toBe(200);
    expect(remove).toHaveBeenCalledWith(id);

    remove.mockRejectedValue(Object.assign(new Error("restrict"), { errno: "23001" }));
    expect((await call("DELETE", `${base}/${id}`)).status).toBe(409);

    remove.mockRejectedValue(new Error("down"));
    expect((await call("DELETE", `${base}/${id}`)).status).toBe(500);
  });

  it("lists connections with their config for admins, and gives any signed-in user the id, name and type of each, nothing else", async () => {
    {
      signIn({ groups: ["admin"] });
      spyOn(alertConnectionDAO, "list").mockResolvedValue([row]);

      expect(await (await call("GET", base)).json()).toEqual([row]);
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["writers"] });
      const options = spyOn(alertConnectionDAO, "options").mockResolvedValue([{ id, name: "SMTP", type: "email" }]);

      const response = await call("GET", "/api/alert-connections?limit=200");
      const text = await response.text();

      expect(response.status).toBe(200);
      expect(JSON.parse(text)).toEqual([{ id, name: "SMTP", type: "email" }]);
      expect(text).not.toContain("host");
      expect(options).toHaveBeenCalledWith({ limit: 200 });
    }
  });
});

describe("GET /api/alert-connections", () => {
});
