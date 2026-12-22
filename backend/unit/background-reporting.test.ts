import { expect, it, mock, spyOn } from "bun:test";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { metricsDAO } from "clickhouse";
import { redis } from "bun";
import * as sourceMaps from "../source-maps";
import * as tracking from "../issues/tracking";
import { handleEvents } from "../consumer";
import { evaluateThresholdRules } from "../alerting/evaluation";
import { startAlertSweeper } from "../alerting/sweeper";
import { sdkItems } from "../domain/ingest";
import { observability } from "../observability";
import type { JsMsg } from "@nats-io/jetstream";

const quiet = () => {
  spyOn(console, "error").mockReturnValue();
  return spyOn(observability, "report").mockReturnValue();
};

const messageOf = (...lines: string[]) =>
  ({ string: () => lines.join("\n"), ack: mock(() => {}) }) as unknown as JsMsg;

it("reports an event whose side effects fail to apply, but not an unparsable one, a data condition", async () => {
  {
    const report = quiet();
    const failure = new Error("db down");
    spyOn(tracking, "applyIngestedEvent").mockRejectedValue(failure);

    await handleEvents(
      messageOf(JSON.stringify({ appId: "a", projectId: "p", receivedAt: "t" })),
    );

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(failure);
  }
  {
    mock.clearAllMocks();
    const report = quiet();

    await handleEvents(messageOf("{not json"));

    expect(report).not.toHaveBeenCalled();
  }
});

it("reports a threshold rule that fails to evaluate, an alert sweep that fails and a failed symbolication", async () => {
  {
    const report = quiet();
    const failure = new Error("clickhouse down");
    spyOn(alertRuleDAO, "listEnabled").mockResolvedValue([
      { id: "r", name: "rule", metric: "event_count", windowSeconds: 60 },
    ] as never);
    spyOn(alertChannelDAO, "listIdentities").mockResolvedValue([]);
    spyOn(metricsDAO, "count").mockRejectedValue(failure);

    await evaluateThresholdRules("app", "project");

    expect(report).toHaveBeenCalledWith(failure);
  }
  {
    mock.clearAllMocks();
    const report = quiet();
    let sweep!: () => Promise<void>;
    spyOn(Bun, "cron").mockImplementation(((_: string, run: () => Promise<void>) => {
      sweep = run;
      return { unref() {} };
    }) as never);
    const failure = new Error("redis down");
    spyOn(redis, "send").mockRejectedValue(failure);

    startAlertSweeper();
    await sweep();

    expect(report).toHaveBeenCalledWith(failure);
  }
  {
    mock.clearAllMocks();
    const report = quiet();
    const failure = new Error("source map store down");
    spyOn(sourceMaps, "symbolicateFrames").mockRejectedValue(failure);

    await sdkItems(
      { projectId: "p", id: "a", platform: "frontend" },
      {
        header: {},
        items: [{ header: { type: "event" }, payload: { exception: {} } }],
      } as never,
    );

    expect(report).toHaveBeenCalledWith(failure);
  }
});
