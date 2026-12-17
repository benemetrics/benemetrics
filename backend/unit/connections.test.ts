import { describe, expect, it, spyOn } from "bun:test";
import { connectionDAO, type ConnectionRow } from "db/dao/connections";
import * as jiraClient from "../jira";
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
  projectId: "10000",
  projectKey: "OPS",
  issueTypeId: "10001",
};
const jiraRow: ConnectionRow = {
  id,
  name: "Jira",
  type: "jira",
  updatedAt: "2026-12-16T10:00:00.000Z",
  secretsConfigured: ["api_token"],
  siteUrl: jira.siteUrl,
  email: jira.email,
  projectKey: "OPS",
};

describe("connection routes", () => {
  it("refuses everyone who is not an admin", async () => {
    signIn({ groups: ["writers"] });
    const spies = (["create", "list", "update", "updateJira", "delete"] as const).map((name) =>
      spyOn(connectionDAO, name),
    );

    for (const [method, path, body] of [
      ["GET", "/api/settings/connections", undefined],
      ["POST", "/api/settings/connections", { name: "Linear", type: "linear", apiKey: "k" }],
      ["PATCH", `/api/settings/connections/${id}`, { name: "x" }],
      ["PUT", `/api/settings/connections/${id}/jira`, jira],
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
      type: "linear",
      apiKey: "lin_api_x",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(row);
    expect(create).toHaveBeenCalledWith({ name: "Linear", type: "linear", apiKey: "lin_api_x" });
  });

  it("answers 409 when a Linear connection exists", async () => {
    signIn({ groups: ["admin"] });
    spyOn(connectionDAO, "create").mockResolvedValue(undefined);

    const response = await call("POST", "/api/settings/connections", {
      name: "Linear",
      type: "linear",
      apiKey: "k",
    });

    expect(response.status).toBe(409);
  });

  it("rejects an empty name or key, and a missing key (400)", async () => {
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
  });

  it("trims the key, and rejects one that is only whitespace (400)", async () => {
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

  it("replaces a Jira configuration after Jira accepts it, and never echoes the token", async () => {
    signIn({ groups: ["admin"] });
    const check = spyOn(jiraClient, "checkJiraAccess").mockResolvedValue(undefined);
    const update = spyOn(connectionDAO, "updateJira").mockResolvedValue(jiraRow);
    const { name: _name, type: _type, ...config } = jira;

    const response = await call("PUT", `/api/settings/connections/${id}/jira`, { ...config, apiToken: " jira-token\n" });

    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("jira-token");
    expect(check).toHaveBeenCalledWith({ siteUrl: jira.siteUrl, email: jira.email, apiToken: "jira-token" });
    expect(update).toHaveBeenCalledWith(id, config);
  });

  it("saves nothing when Jira refuses the new configuration (400), and 404 for an unknown connection", async () => {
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

  it("creates a Jira connection after checking the access, and never echoes the token", async () => {
    signIn({ groups: ["admin"] });
    const check = spyOn(jiraClient, "checkJiraAccess").mockResolvedValue(undefined);
    const create = spyOn(connectionDAO, "create").mockResolvedValue(jiraRow);

    const response = await call("POST", "/api/settings/connections", { ...jira, apiToken: " jira-token\n" });

    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("jira-token");
    expect(check).toHaveBeenCalledWith({ siteUrl: jira.siteUrl, email: jira.email, apiToken: "jira-token" });
    expect(create).toHaveBeenCalledWith({ ...jira, apiToken: "jira-token" });
  });

  it("rejects a Jira token Jira refuses (400) and stores nothing", async () => {
    signIn({ groups: ["admin"] });
    spyOn(jiraClient, "checkJiraAccess").mockRejectedValue(new Error("Jira responded with status 401"));
    const create = spyOn(connectionDAO, "create");

    const response = await call("POST", "/api/settings/connections", jira);

    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("answers 409 when a tracker is already connected, for Jira too", async () => {
    signIn({ groups: ["admin"] });
    spyOn(jiraClient, "checkJiraAccess").mockResolvedValue(undefined);
    spyOn(connectionDAO, "create").mockResolvedValue(undefined);

    expect((await call("POST", "/api/settings/connections", jira)).status).toBe(409);
  });

  it("only takes a plain https atlassian.net site, on create and on both dropdown routes", async () => {
    signIn({ groups: ["admin"] });
    const check = spyOn(jiraClient, "checkJiraAccess");
    const projects = spyOn(jiraClient, "listJiraProjects");
    const types = spyOn(jiraClient, "listJiraIssueTypes");
    const create = spyOn(connectionDAO, "create");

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
      const access = { siteUrl, email: jira.email, apiToken: jira.apiToken };
      expect((await call("POST", "/api/settings/connections", { ...jira, siteUrl })).status).toBe(400);
      expect((await call("POST", "/api/settings/connections/jira/projects", access)).status).toBe(400);
      expect(
        (await call("POST", "/api/settings/connections/jira/issue-types", { ...access, projectId: "1" })).status,
      ).toBe(400);
    }
    for (const spy of [check, projects, types, create]) expect(spy).not.toHaveBeenCalled();
  });

  it("lists Jira projects and issue types for the form", async () => {
    signIn({ groups: ["admin"] });
    const access = { siteUrl: jira.siteUrl, email: jira.email, apiToken: jira.apiToken };
    spyOn(jiraClient, "listJiraProjects").mockResolvedValue([{ id: "10000", key: "OPS", name: "Ops" }]);
    const types = spyOn(jiraClient, "listJiraIssueTypes").mockResolvedValue([{ id: "1", name: "Bug" }]);

    const projects = await call("POST", "/api/settings/connections/jira/projects", access);
    expect(await projects.json()).toEqual([{ id: "10000", key: "OPS", name: "Ops" }]);
    const issueTypes = await call("POST", "/api/settings/connections/jira/issue-types", {
      ...access,
      projectId: "10000",
    });
    expect(await issueTypes.json()).toEqual([{ id: "1", name: "Bug" }]);
    expect(types).toHaveBeenCalledWith(access, "10000");
  });

  it("answers 400 without Jira's text when Jira fails the dropdown calls", async () => {
    signIn({ groups: ["admin"] });
    spyOn(jiraClient, "listJiraProjects").mockRejectedValue(new Error("Jira responded with status 401"));
    spyOn(jiraClient, "listJiraIssueTypes").mockRejectedValue(new Error("Jira request failed"));
    const access = { siteUrl: jira.siteUrl, email: jira.email, apiToken: jira.apiToken };

    const projects = await call("POST", "/api/settings/connections/jira/projects", access);
    expect(projects.status).toBe(400);
    expect(await projects.text()).not.toContain("status 401");
    expect(
      (await call("POST", "/api/settings/connections/jira/issue-types", { ...access, projectId: "1" })).status,
    ).toBe(400);
  });

  it("refuses non-admins on the Jira dropdown routes", async () => {
    signIn({ groups: ["writers"] });
    const projects = spyOn(jiraClient, "listJiraProjects");
    const access = { siteUrl: jira.siteUrl, email: jira.email, apiToken: jira.apiToken };

    expect((await call("POST", "/api/settings/connections/jira/projects", access)).status).toBe(403);
    expect(
      (await call("POST", "/api/settings/connections/jira/issue-types", { ...access, projectId: "1" })).status,
    ).toBe(403);
    expect(projects).not.toHaveBeenCalled();
  });
});
