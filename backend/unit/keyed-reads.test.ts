import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { appQueryKeyDAO } from "db/dao/app-query-keys";
import { appDAO } from "db/dao/apps";
import { issueSuggestionDAO } from "db/dao/ai/suggestions";
import { appAiSettingsDAO } from "db/dao/ai/settings";
import { metricsDAO, releaseEventsDAO } from "clickhouse";
import * as auth from "../auth";
import { call } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const otherAppId = "0190f5a0-0000-7000-8000-00000000000b";
const projectId = "0190f5a0-0000-7000-8000-000000000001";
const authorization = "ApiKey bmq_0123456789abcdef0123456789abcdef";
const keyed = () => {
  spyOn(auth, "bearerUser");
  return spyOn(appQueryKeyDAO, "authenticate").mockResolvedValue({ appId, projectId });
};
const get = (path: string, app = appId) =>
  call("GET", `/api/apps/${app}/${path}`, undefined, { authorization });

describe("an app's query key reads its metrics", () => {
  it("reads stats, series and breakdown of the key's app", async () => {
    keyed();
    const stats = spyOn(metricsDAO, "stats").mockResolvedValue(undefined);
    const series = spyOn(metricsDAO, "series").mockResolvedValue([]);
    const breakdown = spyOn(metricsDAO, "breakdown").mockResolvedValue([]);

    expect((await get("metrics/stats?metric=duration")).status).toBe(200);
    expect((await get("metrics/series?metric=duration")).status).toBe(200);
    expect((await get("metrics/breakdown?metric=duration")).status).toBe(200);

    for (const read of [stats, series, breakdown])
      expect(read).toHaveBeenCalledWith(
        expect.objectContaining({ projectId, appIds: [appId], metric: "duration" }),
      );
  });

  it("reads the crash-free figures, release totals, releases and measurements", async () => {
    keyed();
    const crashFree = spyOn(releaseEventsDAO, "crashFree").mockResolvedValue({} as never);
    const totals = spyOn(releaseEventsDAO, "totals").mockResolvedValue({} as never);
    spyOn(releaseEventsDAO, "list").mockResolvedValue([]);
    spyOn(metricsDAO, "listMeasurements").mockResolvedValue({ data: [], nextCursor: null } as never);

    expect((await get("crash-free")).status).toBe(200);
    expect((await get("releases/totals")).status).toBe(200);
    expect((await get("releases")).status).toBe(200);
    expect((await get("measurements")).status).toBe(200);
    expect(crashFree).toHaveBeenCalledWith(projectId, appId);
    expect(totals).toHaveBeenCalledWith(projectId, appId);
  });

  it("reaches no other app, nothing but those reads, no AI suggestion or AI settings and no project, and an unknown key is 401", async () => {
    {
      keyed();
      const stats = spyOn(metricsDAO, "stats").mockResolvedValue(undefined);

      expect((await get("metrics/stats?metric=duration", otherAppId)).status).toBe(404);
      expect(stats).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      keyed();
      const find = spyOn(appDAO, "findById");
      const rotate = spyOn(appDAO, "rotatePublicKey");

      for (const path of ["", "rules", "events", "issues", "metric-cards"])
        expect((await get(path)).status).toBe(403);
      expect(
        (await call("POST", `/api/apps/${appId}/rotate-key`, undefined, { authorization })).status,
      ).toBe(403);
      expect(
        (await call("PATCH", `/api/apps/${appId}`, { name: "x" }, { authorization })).status,
      ).toBe(403);
      expect([find, rotate].map((spy) => spy.mock.calls.length)).toEqual([0, 0]);
    }
    {
      mock.clearAllMocks();
      keyed();
      const claim = spyOn(issueSuggestionDAO, "claim");
      const find = spyOn(issueSuggestionDAO, "find");
      const settings = spyOn(appAiSettingsDAO, "set");
      const issueId = "0190f5a0-0000-7000-8000-0000000000e1";
      const headers = { authorization };

      expect(
        (await call("POST", `/api/apps/${appId}/issues/${issueId}/suggestion`, undefined, headers)).status,
      ).toBe(403);
      expect((await get(`issues/${issueId}/suggestion`)).status).toBe(403);
      expect((await get("ai-settings")).status).toBe(403);
      expect(
        (await call("PUT", `/api/apps/${appId}/ai-settings`, { dailyLimit: 1, autoMinRate: null, sendSource: true }, headers)).status,
      ).toBe(403);
      expect([claim, find, settings].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);
    }
    {
      mock.clearAllMocks();
      keyed();

      expect((await call("GET", "/api/projects", undefined, { authorization })).status).toBe(403);
      expect((await call("GET", `/api/projects/${projectId}`, undefined, { authorization })).status).toBe(404);
    }
    {
      mock.clearAllMocks();
      const authenticate = keyed();
      const bearerUser = spyOn(auth, "bearerUser");
      spyOn(metricsDAO, "stats").mockResolvedValue(undefined);

      expect((await get("metrics/stats?metric=duration")).status).toBe(200);
      expect(bearerUser).not.toHaveBeenCalled();

      authenticate.mockResolvedValue(undefined);
      expect((await get("metrics/stats?metric=duration")).status).toBe(401);
    }
  });
});
