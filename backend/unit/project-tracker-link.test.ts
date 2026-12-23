import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { connectionDAO } from "db/dao/connections";
import { projectTrackerLinkDAO } from "db/dao/project-tracker-links";
import { scopeDAO } from "db/dao/permissions/scope";
import * as jiraClient from "../jira";
import * as linearClient from "../linear";
import { call, signIn } from "./helpers";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const linkPath = `/api/projects/${projectId}/tracker-link`;
const optionsPath = `/api/projects/${projectId}/tracker-options`;
const link = { externalId: "10000", externalKey: "OPS", issueTypeId: "10004" };

function member(writable: boolean) {
  signIn();
  spyOn(scopeDAO, "check").mockResolvedValue({ writable });
}

describe("project tracker link routes", () => {
  it("reads, writes and unlinks the link: 404 with an empty body when none, trimmed on write, 404 when no tracker is connected, 400 for empty fields, 200 on unlink whether or not there was one", async () => {
    {
      member(false);
      const get = spyOn(projectTrackerLinkDAO, "get").mockResolvedValueOnce(link);

      const found = await call("GET", linkPath);
      expect(found.status).toBe(200);
      expect(await found.json()).toEqual(link);
      expect(get).toHaveBeenCalledWith(projectId);

      get.mockResolvedValueOnce(undefined);
      const missing = await call("GET", linkPath);
      expect(missing.status).toBe(404);
      expect(await missing.text()).toBe("");
    }
    {
      mock.clearAllMocks();
      member(true);
      const put = spyOn(projectTrackerLinkDAO, "put").mockResolvedValueOnce(link);

      const saved = await call("PUT", linkPath, { externalId: " 10000\n", externalKey: " OPS ", issueTypeId: " 10004 " });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual(link);
      expect(put).toHaveBeenCalledWith(projectId, link);

      await call("PUT", linkPath, { externalId: "t1", externalKey: "ENG" });
      expect(put).toHaveBeenLastCalledWith(projectId, { externalId: "t1", externalKey: "ENG" });

      put.mockResolvedValueOnce(undefined);
      expect((await call("PUT", linkPath, link)).status).toBe(404);
      for (const body of [{ externalId: " ", externalKey: "OPS" }, { externalId: "1", externalKey: "" }, { externalId: "1" }])
        expect((await call("PUT", linkPath, body)).status).toBe(400);
    }
    {
      mock.clearAllMocks();
      member(true);
      const remove = spyOn(projectTrackerLinkDAO, "delete").mockResolvedValue(undefined);

      for (let i = 0; i < 2; i++) {
        const response = await call("DELETE", linkPath);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("");
      }
      expect(remove).toHaveBeenCalledWith(projectId);
    }
  });

  it("lets only writers change the link, and only members of the project see it", async () => {
    member(false);
    const put = spyOn(projectTrackerLinkDAO, "put");
    const remove = spyOn(projectTrackerLinkDAO, "delete");

    expect((await call("PUT", linkPath, link)).status).toBe(403);
    expect((await call("DELETE", linkPath)).status).toBe(403);
    expect(put).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    spyOn(scopeDAO, "check").mockResolvedValue(undefined);
    spyOn(projectTrackerLinkDAO, "get");
    expect((await call("GET", linkPath)).status).toBe(404);
    expect(projectTrackerLinkDAO.get).not.toHaveBeenCalled();
  });
});

describe("tracker options route", () => {
  it("lists the Jira projects and the Linear teams with the stored credential, and answers 404 with an empty body when no tracker is connected", async () => {
    {
      member(true);
      spyOn(connectionDAO, "trackerSecret").mockResolvedValue({
        type: "jira",
        siteUrl: "https://acme.atlassian.net",
        email: "ops@acme.com",
        apiToken: "jira-token",
      });
      const list = spyOn(jiraClient, "listJiraProjects").mockResolvedValue([{ id: "10000", key: "OPS", name: "Ops" }]);
      spyOn(jiraClient, "findJiraBugTypeId").mockResolvedValue("10004");

      const response = await call("GET", optionsPath);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([{ id: "10000", key: "OPS", name: "Ops", issueTypeId: "10004" }]);
      expect(list).toHaveBeenCalledWith({ siteUrl: "https://acme.atlassian.net", email: "ops@acme.com", apiToken: "jira-token" });
    }
    {
      mock.clearAllMocks();
      member(true);
      spyOn(connectionDAO, "trackerSecret").mockResolvedValue({ type: "linear", apiKey: "lin_api_x" });
      const list = spyOn(linearClient, "listLinearTeams").mockResolvedValue([{ id: "t1", key: "ENG", name: "Engineering" }]);

      const response = await call("GET", optionsPath);

      expect(await response.json()).toEqual([{ id: "t1", key: "ENG", name: "Engineering" }]);
      expect(list).toHaveBeenCalledWith("lin_api_x");
    }
    {
      mock.clearAllMocks();
      member(true);
      spyOn(connectionDAO, "trackerSecret").mockResolvedValue(undefined);

      const response = await call("GET", optionsPath);

      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
    }
  });

  it("refuses a reader before reading any credential", async () => {
    member(false);
    const secret = spyOn(connectionDAO, "trackerSecret");

    expect((await call("GET", optionsPath)).status).toBe(403);
    expect(secret).not.toHaveBeenCalled();
  });

  it("answers 502 with a fixed message, never the token or the tracker's text", async () => {
    member(true);
    spyOn(connectionDAO, "trackerSecret").mockResolvedValue({
      type: "jira",
      siteUrl: "https://acme.atlassian.net",
      email: "ops@acme.com",
      apiToken: "jira-token",
    });
    spyOn(jiraClient, "listJiraProjects").mockRejectedValue(new Error("Jira responded with status 401"));
    spyOn(jiraClient, "findJiraBugTypeId").mockResolvedValue("10004");

    const response = await call("GET", optionsPath);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Jira could not be reached" });

    spyOn(connectionDAO, "trackerSecret").mockResolvedValue({ type: "linear", apiKey: "lin_api_x" });
    spyOn(linearClient, "listLinearTeams").mockRejectedValue(new Error("Linear request failed"));
    const linear = await call("GET", optionsPath);
    expect(linear.status).toBe(502);
    expect(await linear.json()).toEqual({ error: "Linear could not be reached" });
  });
});
