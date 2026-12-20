import { expect, it, spyOn } from "bun:test";
import { issueEventsDAO } from "clickhouse";
import { MAX_LIMIT } from "clickhouse/cursor";
import { issueSuggestionDAO } from "db/dao/ai/suggestions";
import { suggestBusyIssues } from "../issues/auto-suggest";

it("continues past an ineligible page and stops when the budget is used", async () => {
  const page = Array.from({ length: MAX_LIMIT }, (_, i) => ({ fingerprint: String(i), count: 10 }));
  const busy = spyOn(issueEventsDAO, "busy")
    .mockResolvedValueOnce(page)
    .mockResolvedValue(page);
  const claim = spyOn(issueSuggestionDAO, "claimAuto")
    .mockResolvedValueOnce(0)
    .mockResolvedValue(1);

  await suggestBusyIssues({ appId: "app", autoMinRate: 0.5, remaining: 1 });
  expect(busy).toHaveBeenCalledTimes(2);
  expect(busy.mock.calls[1]![0].cursor).toEqual(page.at(-1)!);
  expect(claim).toHaveBeenCalledWith("app", 0.5, page.map(({ fingerprint }) => fingerprint));
});

it("does not claim an empty page", async () => {
  spyOn(issueEventsDAO, "busy").mockResolvedValue([]);
  const claim = spyOn(issueSuggestionDAO, "claimAuto");
  await suggestBusyIssues({ appId: "app", autoMinRate: 1, remaining: 10 });
  expect(claim).not.toHaveBeenCalled();
});

it("skips automatic suggestions while disabled or the ClickHouse circuit is open", async () => {
  const { redis } = await import("bun");
  const clickhouse = await import("clickhouse");
  const { aiConnectionDAO } = await import("db/dao/ai/connection");
  const { startAlertSweeper } = await import("../alerting/sweeper");
  const { appAiSettingsDAO } = await import("db/dao/ai/settings");
  const { alertRuleDAO } = await import("db/dao/alerts/rules");
  spyOn(redis, "send").mockResolvedValue("OK");
  const cron = spyOn(Bun, "cron").mockReturnValue({ unref() {} } as never);
  const model = spyOn(aiConnectionDAO, "find").mockResolvedValue(undefined);
  const circuit = spyOn(clickhouse, "isClickHouseCircuitOpen").mockReturnValue(false);
  const list = spyOn(appAiSettingsDAO, "listAuto").mockResolvedValue([]);
  spyOn(alertRuleDAO, "listThresholdApps").mockResolvedValue([]);

  startAlertSweeper();
  const tick = cron.mock.calls[0]![1] as unknown as () => Promise<void>;
  await tick();
  model.mockResolvedValue({ baseUrl: "https://ai.test/v1", model: "model", keyConfigured: false });
  circuit.mockReturnValue(true);
  await tick();
  expect(list).not.toHaveBeenCalled();

  circuit.mockReturnValue(false);
  await tick();
  expect(list).toHaveBeenCalledTimes(1);
});

it("stops paging when the shared sweep deadline is reached", async () => {
  const controller = new AbortController();
  const busy = spyOn(issueEventsDAO, "busy").mockImplementation(async () => {
    controller.abort();
    return Array.from({ length: MAX_LIMIT }, (_, i) => ({ fingerprint: String(i), count: 10 }));
  });
  const claim = spyOn(issueSuggestionDAO, "claimAuto").mockResolvedValue(0);
  await suggestBusyIssues({ appId: "app", autoMinRate: 1, remaining: 10 }, controller.signal);
  expect(busy).toHaveBeenCalledTimes(1);
  expect(claim).not.toHaveBeenCalled();
});
