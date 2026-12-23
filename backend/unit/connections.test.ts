import {
  beforeEach, describe, expect, it,
  spyOn, mock,
} from "bun:test";
import { connectionDAO, type ConnectionRow } from "db/dao/connections";
import * as jiraClient from "../jira";
import * as linearClient from "../linear";
import { call, signIn } from "./helpers";

const id = "2f1c7d1e-0000-7000-8000-000000000001";
const row: ConnectionRow = {
  id,
  name: "Linear",
  type: "linear",
  updatedAt: "2026-12-16T10:00:00.000Z",
  secretsConfigured: ["api_key"],
};

const jira = {
  name: "Jira",
  type: "jira" as const,
  siteUrl: "https://acme.atlassian.net",
  email: "ops@acme.com",
  apiToken: "jira-token",
};
const jiraRow: ConnectionRow = {
  id,
  name: "Jira",
  type: "jira",
  updatedAt: "2026-12-16T10:00:00.000Z",
  secretsConfigured: ["api_token"],
  siteUrl: jira.siteUrl,
  email: jira.email,
};

describe("connection routes", () => {
  beforeEach(() => {
    spyOn(linearClient, "checkLinearAccess").mockResolvedValue(undefined);
  });

  it("saves a Linear key only after Linear accepts it, on create and on patch, and checks nothing when only the name changes", async () => {
    signIn({ groups: ["admin"] });
    const check = spyOn(linearClient, "checkLinearAccess");
    const create = spyOn(connectionDAO, "create").mockResolvedValue(row);
    const update = spyOn(connectionDAO, "update").mockResolvedValue(row);
    const linear = { name: "Linear", type: "linear", apiKey: " lin_api_x\n" };

    expect((await call("POST", "/api/settings/connections", linear)).status).toBe(200);
    expect((await call("PATCH", `/api/settings/connections/${id}`, { apiKey: "lin_api_y" })).status).toBe(200);
    expect(check.mock.calls.map(([key]) => key)).toEqual(["lin_api_x", "lin_api_y"]);

    await call("PATCH", `/api/settings/connections/${id}`, { name: "Ops" });
    expect(check).toHaveBeenCalledTimes(2);

    mock.clearAllMocks();
    check.mockRejectedValue(new Error("Linear responded with status 401"));
    const refusedCreate = await call("POST", "/api/settings/connections", linear);
    expect(refusedCreate.status).toBe(400);
    expect(await refusedCreate.json()).toEqual({ error: "Linear did not accept the key" });
    expect((await call("PATCH", `/api/settings/connections/${id}`, { apiKey: "lin_api_y" })).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses everyone who is not an admin, creates a connection never echoing the key, and answers 409 when a Linear connection exists", async () => {
    {
      signIn({ groups: ["writers"] });
      const spies = (["create", "list", "update", "updateJira", "delete"] as const).map((name) =>
        spyOn(connectionDAO, name),
      );

      for (const [method, path, body] of [
        ["GET", "/api/settings/connections", undefined],
        ["POST", "/api/settings/connections", { name: "Linear", type: "linear", apiKey: "k" }],
        ["PATCH", `/api/settings/connections/${id}`, { name: "x" }],
        ["PUT", `/api/settings/connections/${id}/jira`, jira],
        ["POST", "/api/settings/connections/jira/check", jira],
        ["POST", "/api/settings/connections/linear/check", { apiKey: "k" }],
        ["DELETE", `/api/settings/connections/${id}`, undefined],
      ] as const)
        expect((await call(method, path, body)).status).toBe(403);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      const create = spyOn(connectionDAO, "create").mockResolvedValue(row);

      const response = await call("POST", "/api/settings/connections", {
        name: "Linear",
        type: "linear",
        apiKey: "lin_api_x",
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(row);
      expect(create).toHaveBeenCalledWith({ name: "Linear", type: "linear", apiKey: "lin_api_x" });
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      spyOn(connectionDAO, "create").mockResolvedValue(undefined);

      const response = await call("POST", "/api/settings/connections", {
        name: "Linear",
        type: "linear",
        apiKey: "k",
      });

      expect(response.status).toBe(409);
    }
  });

  it("rejects an empty name or key, and trims the key, rejecting one of only whitespace (400)", async () => {
    {
      signIn({ groups: ["admin"] });
      const create = spyOn(connectionDAO, "create");

      for (const body of [
        { name: "", type: "linear", apiKey: "k" },
        { name: "n", type: "linear", apiKey: "" },
        { name: "n", type: "linear" },
        { name: "n", apiKey: "k" },
        { name: "n", type: "other", apiKey: "k" },
      ])
        expect((await call("POST", "/api/settings/connections", body)).status).toBe(400);
      expect(create).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      const create = spyOn(connectionDAO, "create").mockResolvedValue(row);
      const update = spyOn(connectionDAO, "update").mockResolvedValue(row);

      await call("POST", "/api/settings/connections", { name: "Linear", type: "linear", apiKey: " lin_api_x\n" });
      expect(create).toHaveBeenCalledWith({ name: "Linear", type: "linear", apiKey: "lin_api_x" });

      await call("PATCH", `/api/settings/connections/${id}`, { apiKey: "\tnew \n" });
      expect(update).toHaveBeenCalledWith(id, { apiKey: "new" });

      for (const apiKey of ["  ", "\n"]) {
        expect(
          (await call("POST", "/api/settings/connections", { name: "Linear", type: "linear", apiKey })).status,
        ).toBe(400);
        expect(
          (await call("PATCH", `/api/settings/connections/${id}`, { apiKey })).status,
        ).toBe(400);
      }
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

  it("replaces a Jira configuration after Jira accepts it, saving nothing when Jira refuses (400), and 404 for an unknown connection", async () => {
    {
      signIn({ groups: ["admin"] });
      const check = spyOn(jiraClient, "checkJiraAccess").mockResolvedValue(undefined);
      const update = spyOn(connectionDAO, "updateJira").mockResolvedValue(jiraRow);
      const { name: _name, type: _type, ...config } = jira;

      const response = await call("PUT", `/api/settings/connections/${id}/jira`, { ...config, apiToken: " jira-token\n" });

      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain("jira-token");
      expect(check).toHaveBeenCalledWith({ siteUrl: jira.siteUrl, email: jira.email, apiToken: "jira-token" });
      expect(update).toHaveBeenCalledWith(id, config);
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      const check = spyOn(jiraClient, "checkJiraAccess").mockRejectedValueOnce(new Error("Jira responded with status 401"));
      const update = spyOn(connectionDAO, "updateJira").mockResolvedValue(undefined);
      const { name: _name, type: _type, ...config } = jira;

      const refused = await call("PUT", `/api/settings/connections/${id}/jira`, config);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({ error: "Jira did not accept the site, email and token" });
      expect(update).not.toHaveBeenCalled();

      check.mockResolvedValue(undefined);
      expect((await call("PUT", `/api/settings/connections/${id}/jira`, config)).status).toBe(404);
      expect(
        (await call("PUT", `/api/settings/connections/${id}/jira`, { ...config, siteUrl: "https://evil.example.com" })).status,
      ).toBe(400);
    }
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

  it("creates a Jira connection after checking the access, rejecting a token Jira refuses (400) and answering 409 when a tracker is already connected", async () => {
    {
      signIn({ groups: ["admin"] });
      const check = spyOn(jiraClient, "checkJiraAccess").mockResolvedValue(undefined);
      const create = spyOn(connectionDAO, "create").mockResolvedValue(jiraRow);

      const response = await call("POST", "/api/settings/connections", { ...jira, apiToken: " jira-token\n" });

      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain("jira-token");
      expect(check).toHaveBeenCalledWith({ siteUrl: jira.siteUrl, email: jira.email, apiToken: "jira-token" });
      expect(create).toHaveBeenCalledWith({ ...jira, apiToken: "jira-token" });
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      spyOn(jiraClient, "checkJiraAccess").mockRejectedValue(new Error("Jira responded with status 401"));
      const create = spyOn(connectionDAO, "create");

      const response = await call("POST", "/api/settings/connections", jira);

      expect(response.status).toBe(400);
      expect(create).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      spyOn(jiraClient, "checkJiraAccess").mockResolvedValue(undefined);
      spyOn(connectionDAO, "create").mockResolvedValue(undefined);

      expect((await call("POST", "/api/settings/connections", jira)).status).toBe(409);
    }
  });

  it("checks a Linear key without storing anything: 200 when Linear accepts it, 400 when it refuses, 400 for an empty key", async () => {
    signIn({ groups: ["admin"] });
    const check = spyOn(linearClient, "checkLinearAccess").mockResolvedValueOnce(undefined);

    const accepted = await call("POST", "/api/settings/connections/linear/check", { apiKey: " lin_api_x\n" });
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toBe("");
    expect(check).toHaveBeenCalledWith("lin_api_x");

    check.mockRejectedValueOnce(new Error("Linear responded with status 401"));
    const refused = await call("POST", "/api/settings/connections/linear/check", { apiKey: "lin_api_x" });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "Linear did not accept the key" });

    expect((await call("POST", "/api/settings/connections/linear/check", { apiKey: " " })).status).toBe(400);
  });

  it("checks Jira's site, email and token without storing anything, and only takes a plain https atlassian.net site, on create and on edit", async () => {
    {
      signIn({ groups: ["admin"] });
      const check = spyOn(jiraClient, "checkJiraAccess").mockResolvedValueOnce(undefined);
      const { name: _name, type: _type, ...access } = jira;

      const accepted = await call("POST", "/api/settings/connections/jira/check", { ...access, apiToken: " jira-token\n" });
      expect(accepted.status).toBe(200);
      expect(await accepted.text()).toBe("");
      expect(check).toHaveBeenCalledWith(access);

      check.mockRejectedValueOnce(new Error("Jira responded with status 401"));
      const refused = await call("POST", "/api/settings/connections/jira/check", access);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({ error: "Jira did not accept the site, email and token" });
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      const check = spyOn(jiraClient, "checkJiraAccess");
      const create = spyOn(connectionDAO, "create");
      const update = spyOn(connectionDAO, "updateJira");
      const { name: _name, type: _type, ...config } = jira;

      for (const siteUrl of [
        "https://acme.atlassian.net@evil.com",
        "https://evil.com/acme.atlassian.net",
        "https://acme.atlassian.net/",
        "https://acme.atlassian.net/path",
        "https://acme.atlassian.net:8443",
        "http://acme.atlassian.net",
        "https://ACME.atlassian.net",
        "https://acme.atlassian.net.evil.com",
        "https://atlassian.net",
        "",
      ]) {
        expect((await call("POST", "/api/settings/connections", { ...jira, siteUrl })).status).toBe(400);
        expect((await call("PUT", `/api/settings/connections/${id}/jira`, { ...config, siteUrl })).status).toBe(400);
        expect((await call("POST", "/api/settings/connections/jira/check", { ...config, siteUrl })).status).toBe(400);
      }
      for (const spy of [check, create, update]) expect(spy).not.toHaveBeenCalled();
    }
  });
});
