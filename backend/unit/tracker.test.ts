import { describe, expect, it, spyOn } from "bun:test";
import { connectionDAO } from "db/dao/connections";
import { call, signIn } from "./helpers";

describe("tracker route", () => {
  it("tells any signed-in user which tracker is connected", async () => {
    signIn({ groups: [] });
    const tracker = { type: "jira" as const, siteUrl: "https://acme.atlassian.net", projectId: "1", issueTypeId: "2" };
    spyOn(connectionDAO, "tracker").mockResolvedValue(tracker);

    const response = await call("GET", "/api/tracker");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(tracker);
  });

  it("answers 404 with an empty body when none is connected", async () => {
    signIn({ groups: [] });
    spyOn(connectionDAO, "tracker").mockResolvedValue(undefined);

    const response = await call("GET", "/api/tracker");

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });

  it("asks for a token (401)", async () => {
    expect((await call("GET", "/api/tracker")).status).toBe(401);
  });
});
