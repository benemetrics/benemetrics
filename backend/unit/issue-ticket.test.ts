import { describe, expect, it, spyOn } from "bun:test";
import { connectionDAO } from "db/dao/connections";
import { scopeDAO } from "db/dao/permissions/scope";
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
    spyOn(connectionDAO, "linearKeyForIssue").mockResolvedValue(key);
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

  it("answers 404 with no connection or a foreign issue, without calling Linear", async () => {
    reach();
    const keyFor = spyOn(connectionDAO, "linearKeyForIssue").mockResolvedValue(undefined);
    const find = spyOn(linear, "findLinearTicket");

    expect((await call("GET", path)).status).toBe(404);
    expect(keyFor).toHaveBeenCalledWith(appId, issueId);
    expect(find).not.toHaveBeenCalled();
  });

  it("answers 404 when Linear finds nothing", async () => {
    reach();
    spyOn(connectionDAO, "linearKeyForIssue").mockResolvedValue(key);
    spyOn(linear, "findLinearTicket").mockResolvedValue(null);

    expect((await call("GET", path)).status).toBe(404);
  });

  it("answers 502 when Linear fails, with no upstream text", async () => {
    reach();
    spyOn(connectionDAO, "linearKeyForIssue").mockResolvedValue(key);
    spyOn(linear, "findLinearTicket").mockRejectedValue(new Error("upstream-marker"));

    const response = await call("GET", path);

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("upstream-marker");
  });

  it("asks for a token (401) and for an app in scope (404)", async () => {
    expect((await call("GET", path)).status).toBe(401);
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue(undefined);
    expect((await call("GET", path)).status).toBe(404);
  });
});
