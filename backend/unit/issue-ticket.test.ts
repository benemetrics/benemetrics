import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { connectionDAO } from "db/dao/connections";
import { scopeDAO } from "db/dao/permissions/scope";
import * as jira from "../jira";
import * as linear from "../linear";
import { call, signIn } from "./helpers";

const appId = "2f1c7d1e-0000-7000-8000-000000000002";
const issueId = "2f1c7d1e-0000-7000-8000-000000000001";
const path = `/api/apps/${appId}/issues/${issueId}/ticket`;
const key = "lin_api_secret";

function reach() {
  signIn();
  spyOn(scopeDAO, "app").mockResolvedValue({ projectId: "p", writable: false });
}

describe("issue ticket route", () => {
  it("answers the ticket Linear holds for the issue, never the key", async () => {
    reach();
    spyOn(connectionDAO, "trackerForIssue").mockResolvedValue({ type: "linear", apiKey: key });
    const find = spyOn(linear, "findLinearTicket").mockResolvedValue({
      identifier: "ENG-7",
      url: "https://linear.app/x/issue/ENG-7",
    });

    const response = await call("GET", path);

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      identifier: "ENG-7",
      url: "https://linear.app/x/issue/ENG-7",
    });
    expect(text).not.toContain(key);
    expect(find).toHaveBeenCalledWith(key, issueId);
  });

  it("answers 404 with no connection, a foreign issue or when Linear finds nothing, and 502 when it fails, with no upstream text", async () => {
    {
      reach();
      const keyFor = spyOn(connectionDAO, "trackerForIssue").mockResolvedValue(undefined);
      const find = spyOn(linear, "findLinearTicket");

      expect((await call("GET", path)).status).toBe(404);
      expect(keyFor).toHaveBeenCalledWith(appId, issueId);
      expect(find).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      reach();
      spyOn(connectionDAO, "trackerForIssue").mockResolvedValue({ type: "linear", apiKey: key });
      spyOn(linear, "findLinearTicket").mockResolvedValue(null);

      expect((await call("GET", path)).status).toBe(404);
    }
    {
      mock.clearAllMocks();
      reach();
      spyOn(connectionDAO, "trackerForIssue").mockResolvedValue({ type: "linear", apiKey: key });
      spyOn(linear, "findLinearTicket").mockRejectedValue(new Error("upstream-marker"));

      const response = await call("GET", path);

      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain("upstream-marker");
    }
  });

  it("asks for a token (401) and for an app in scope (404)", async () => {
    expect((await call("GET", path)).status).toBe(401);
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue(undefined);
    expect((await call("GET", path)).status).toBe(404);
  });

  const access = { siteUrl: "https://acme.atlassian.net", email: "ops@acme.com", apiToken: "jira-token-secret" };

  it("answers the Jira ticket for the issue when Jira is the tracker, never the token", async () => {
    reach();
    spyOn(connectionDAO, "trackerForIssue").mockResolvedValue({ type: "jira", ...access });
    const find = spyOn(jira, "findJiraTicket").mockResolvedValue({
      identifier: "OPS-12",
      url: "https://acme.atlassian.net/browse/OPS-12",
    });
    const findLinear = spyOn(linear, "findLinearTicket");

    const response = await call("GET", path);

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ identifier: "OPS-12", url: "https://acme.atlassian.net/browse/OPS-12" });
    expect(text).not.toContain(access.apiToken);
    expect(find).toHaveBeenCalledWith(access, issueId);
    expect(findLinear).not.toHaveBeenCalled();
  });

  it("answers 404 when Jira finds nothing, and 502 when it fails or the stored secret cannot be opened, logging a fixed line and never the token", async () => {
    {
      reach();
      spyOn(connectionDAO, "trackerForIssue").mockResolvedValue({ type: "jira", ...access });
      spyOn(jira, "findJiraTicket").mockResolvedValue(null);

      expect((await call("GET", path)).status).toBe(404);
    }
    {
      mock.clearAllMocks();
      reach();
      spyOn(connectionDAO, "trackerForIssue").mockResolvedValue({ type: "jira", ...access });
      spyOn(jira, "findJiraTicket").mockRejectedValue(new Error("Jira responded with status 401"));
      const log = spyOn(console, "error").mockImplementation(() => {});

      const response = await call("GET", path);

      expect(response.status).toBe(502);
      expect(log).toHaveBeenCalledWith(`[jira] lookup failed for issue ${issueId}: Jira responded with status 401`);
      expect(JSON.stringify(log.mock.calls)).not.toContain(access.apiToken);
    }
    {
      mock.clearAllMocks();
      reach();
      spyOn(connectionDAO, "trackerForIssue").mockRejectedValue(new Error("SECRETS_ENCRYPTION_KEY must be 32 bytes, base64 encoded"));
      const log = spyOn(console, "error").mockImplementation(() => {});

      const response = await call("GET", path);

      expect(response.status).toBe(502);
      expect(log).toHaveBeenCalledWith(
        `[tracker] lookup failed for issue ${issueId}: SECRETS_ENCRYPTION_KEY must be 32 bytes, base64 encoded`,
      );
    }
  });
});
