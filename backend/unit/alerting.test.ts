import { describe, expect, it, spyOn, mock } from "bun:test";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { alertRuleDAO, ChannelInputError } from "db/dao/alerts/rules";
import { issueDAO } from "db/dao/issues";
import { scopeDAO } from "db/dao/permissions/scope";
import { metricsDAO } from "clickhouse";
import { notifiers } from "../alert-channels";
import { evaluateThresholdRules } from "../alerting/evaluation";
import { natsStream, TOPICS } from "../nats";
import { call, signIn } from "./helpers";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const appId = "0190f5a0-0000-7000-8000-00000000000a";
const channelId = "0190f5a0-0000-7000-8000-00000000000c";
const ruleId = "0190f5a0-0000-7000-8000-00000000000d";
const channelsPath = `/api/projects/${projectId}/channels`;
const channelPath = `${channelsPath}/${channelId}`;
const rulesPath = `/api/apps/${appId}/rules`;
const rulePath = `${rulesPath}/${ruleId}`;
const channel = {
  id: channelId,
  name: "ops",
  type: "slack" as const,
  projectId,
  connectionId: "0190f5a0-0000-7000-8000-00000000000e",
  config: { channel: "#alerts" },
  updatedAt: "2026-12-09T00:00:00.000Z",
};
const rule = {
  id: ruleId,
  appId,
  name: "Errors",
  trigger: "threshold" as const,
  metric: "error_count" as const,
  operator: "gt" as const,
  threshold: 2,
  windowSeconds: 3600,
  measurement: null,
  percentile: null,
  isEnabled: true,
  lastTriggeredAt: null as string | null,
  updatedAt: "2026-12-09T00:00:00.000Z",
  channelIds: [] as string[],
  channels: [] as { id: string; name: string; type: "webhook" }[],
};
const threshold = {
  name: "Errors",
  metric: "error_count",
  operator: "gt",
  threshold: 2,
  windowSeconds: 3600,
};

function projectWriter() {
  signIn();
  spyOn(scopeDAO, "check").mockResolvedValue({ writable: true });
}

function appWriter() {
  signIn();
  spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: true });
}

/** `rule` as stored, merged under the row lock like the real DAO. */
function storedRule(current: Partial<typeof rule> = {}) {
  const row = { ...rule, ...current };
  return spyOn(alertRuleDAO, "updateMerged").mockImplementation((async (
    _appId: string,
    _id: string,
    build: (row: typeof rule) => object,
    channelIds?: string[],
  ) => ({
    ...row,
    ...build(row),
    channelIds: channelIds ?? row.channelIds,
  })) as never);
}

describe("channel routes", () => {
  it("creates a channel on a connection with an empty config by default, returns its public fields, refuses a blank name, a bad connection, type or undeclared key (400), and answers 404 when the connection or the project is not there", async () => {
    {
      projectWriter();
      const create = spyOn(alertChannelDAO, "create").mockResolvedValue(channel);

      const response = await call("POST", channelsPath, {
        name: "ops",
        connectionId: channel.connectionId,
      });
      expect(response.status).toBe(200);
      expect(create).toHaveBeenCalledWith({
        name: "ops",
        connectionId: channel.connectionId,
        config: {},
        projectId,
      });
      expect(await response.json()).toMatchObject({ config: { channel: "#alerts" } });
    }
    {
      mock.clearAllMocks();
      projectWriter();
      spyOn(alertChannelDAO, "findInProject").mockResolvedValue(channel);
      const list = spyOn(alertChannelDAO, "list").mockResolvedValue([channel]);

      for (const body of [
        await (await call("GET", channelPath)).json(),
        ...((await (await call("GET", `${channelsPath}?limit=5`)).json()) as []),
      ])
        expect(body).toMatchObject({ config: { channel: "#alerts" }, connectionId: channel.connectionId });
      expect(list).toHaveBeenCalledWith(projectId, { limit: 5 });
    }
    {
      mock.clearAllMocks();
      projectWriter();
      const create = spyOn(alertChannelDAO, "create");
      for (const body of [
        { name: " ", connectionId: channel.connectionId },
        { name: "no connection" },
        { name: "bad", connectionId: "carrier-pigeon" },
        { name: "typed", connectionId: channel.connectionId, type: "webhook" },
        { name: "ok", connectionId: channel.connectionId, projectId },
      ])
        expect((await call("POST", channelsPath, body)).status).toBe(400);
      expect(create).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      projectWriter();
      spyOn(alertChannelDAO, "create").mockResolvedValue(undefined);

      expect((await call("POST", channelsPath, { name: "x", connectionId: channel.connectionId })).status).toBe(404);
    }
  });

  it("patches a channel in the project, 404 for a missing one, and deletes one gone or not unless it is a rule's only target (409)", async () => {
    {
      projectWriter();
      const update = spyOn(alertChannelDAO, "update").mockResolvedValue({
        ...channel,
        name: "renamed",
      });

      const body = { name: "renamed", connectionId: channel.connectionId, config: { channel: "#ops" } };
      expect((await call("PATCH", channelPath, body)).status).toBe(200);
      expect(update).toHaveBeenCalledWith(projectId, channelId, body);

      update.mockResolvedValue(undefined);
      expect((await call("PATCH", channelPath, { name: "x" })).status).toBe(404);
      spyOn(alertChannelDAO, "findInProject").mockResolvedValue(undefined);
      expect((await call("GET", channelPath)).status).toBe(404);
    }
    {
      mock.clearAllMocks();
      projectWriter();
      const remove = spyOn(
        alertChannelDAO,
        "deleteUnlessSoleTarget",
      ).mockResolvedValue(["Errors"]);

      const blocked = await call("DELETE", channelPath);
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toEqual({
        error: "channel is the only target of rule(s): Errors",
      });
      for (const result of [[], undefined]) {
        remove.mockResolvedValue(result);
        const response = await call("DELETE", channelPath);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("");
      }
      expect(remove).toHaveBeenCalledWith(projectId, channelId);
    }
  });

  it("tests a channel, reporting a failure without its transport detail", async () => {
    projectWriter();
    spyOn(alertChannelDAO, "findForDelivery").mockResolvedValue({
      ...channel,
      type: "webhook",
      config: { url: "http://hooks.example.com" },
    });
    const send = spyOn(notifiers, "webhook").mockResolvedValue();
    const log = spyOn(console, "error").mockReturnValue();

    const ok = await call("POST", `${channelPath}/test`);
    expect(await ok.json()).toEqual({
      result: { channelId, channelName: "ops", type: "webhook", ok: true },
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ ruleName: "ops" }),
      { url: "http://hooks.example.com" },
    );

    send.mockRejectedValue(new Error("connect failed for https://hooks.example.com/private-token"));
    const failed = await call("POST", `${channelPath}/test`);
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({
      result: { ok: false, error: "delivery failed" },
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("private-token");
  });
});

describe("rule routes", () => {
  it("creates a threshold rule by default and an issue rule with no threshold fields, keeps a measurement and percentile for latency rules only (400), and answers a channel outside the project with 400", async () => {
    {
      appWriter();
      const create = spyOn(alertRuleDAO, "create").mockResolvedValue(rule);

      expect((await call("POST", rulesPath, threshold)).status).toBe(200);
      expect(create).toHaveBeenLastCalledWith(
        {
          ...threshold,
          trigger: "threshold",
          measurement: null,
          percentile: null,
          appId,
        },
        [],
      );

      expect(
        (await call("POST", rulesPath, { name: "New", trigger: "new_issue" }))
          .status,
      ).toBe(200);
      expect(create).toHaveBeenLastCalledWith(
        {
          name: "New",
          trigger: "new_issue",
          metric: null,
          operator: null,
          threshold: null,
          windowSeconds: null,
          measurement: null,
          percentile: null,
          appId,
        },
        [],
      );
    }
    {
      mock.clearAllMocks();
      appWriter();
      const create = spyOn(alertRuleDAO, "create").mockResolvedValue(rule);
      const latency = { ...threshold, metric: "latency" };

      for (const body of [
        { ...threshold, operator: undefined },
        { ...threshold, threshold: undefined },
        { ...latency, percentile: 95 },
        { ...latency, measurement: "duration" },
        { ...latency, measurement: " ", percentile: 95 },
        { ...threshold, percentile: 95 },
        { ...threshold, trigger: "new_issue" },
        { ...threshold, windowSeconds: 86401 },
        {
          ...threshold,
          channelIds: Array.from({ length: 101 }, () => channelId),
        },
        { ...threshold, extra: true },
      ])
        expect((await call("POST", rulesPath, body)).status).toBe(400);
      expect(create).not.toHaveBeenCalled();

      await call("POST", rulesPath, {
        ...latency,
        measurement: " duration ",
        percentile: 95,
      });
      expect(create.mock.calls[0]![0]).toMatchObject({
        metric: "latency",
        measurement: "duration",
        percentile: 95,
      });
    }
    {
      mock.clearAllMocks();
      appWriter();
      const other = crypto.randomUUID();
      const refusal = new ChannelInputError(
        `unknown alert channel ids for this project: ${other}`,
      );
      spyOn(alertRuleDAO, "create").mockRejectedValue(refusal);
      spyOn(alertRuleDAO, "updateMerged").mockRejectedValue(refusal);

      for (const response of [
        await call("POST", rulesPath, { ...threshold, channelIds: [other] }),
        await call("PATCH", rulePath, { channelIds: [other] }),
      ]) {
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: refusal.message });
      }
    }
  });

  it("merges a patch onto the stored rule, clearing what the new shape drops, and switches back to a threshold only with its fields (400)", async () => {
    {
      appWriter();
      storedRule({
        metric: "latency" as never,
        measurement: "duration" as never,
        percentile: 95 as never,
      });

      const switched = await call("PATCH", rulePath, { metric: "error_count" });
      expect(await switched.json()).toMatchObject({
        metric: "error_count",
        measurement: null,
        percentile: null,
        threshold: 2,
      });

      const regression = await call("PATCH", rulePath, {
        trigger: "regression",
        isEnabled: false,
      });
      expect(await regression.json()).toMatchObject({
        trigger: "regression",
        metric: null,
        windowSeconds: null,
        isEnabled: false,
      });
    }
    {
      mock.clearAllMocks();
      appWriter();
      storedRule({
        ...{ trigger: "regression" as never },
        metric: null as never,
      });

      expect(
        (await call("PATCH", rulePath, { trigger: "threshold" })).status,
      ).toBe(400);
      expect(
        (
          await call("PATCH", rulePath, {
            trigger: "new_issue",
            metric: "error_count",
          })
        ).status,
      ).toBe(400);
      const back = await call("PATCH", rulePath, {
        ...threshold,
        trigger: "threshold",
        channelIds: [],
      });
      expect(await back.json()).toMatchObject({
        trigger: "threshold",
        metric: "error_count",
        channelIds: [],
      });
    }
  });

  it("answers another app's rule with 404, and deletes any rule with 200", async () => {
    appWriter();
    spyOn(alertRuleDAO, "updateMerged").mockResolvedValue(undefined);
    const remove = spyOn(alertRuleDAO, "delete").mockResolvedValue(
      undefined as never,
    );

    expect((await call("PATCH", rulePath, { name: "moved" })).status).toBe(404);
    const response = await call("DELETE", rulePath);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(remove).toHaveBeenCalledWith(appId, ruleId);
  });
});

describe("evaluateThresholdRules", () => {
  const identity = { id: channelId, name: "ops", type: "webhook" as const };

  function sweep(rules: Partial<typeof rule>[], value: number | null = 3) {
    spyOn(alertRuleDAO, "listEnabled").mockResolvedValue(
      rules.map((current) => ({ ...rule, ...current })) as never,
    );
    spyOn(alertChannelDAO, "listIdentities").mockResolvedValue([identity]);
    spyOn(metricsDAO, "count").mockResolvedValue(value ?? 0);
    spyOn(metricsDAO, "quantile").mockResolvedValue(value);
    spyOn(issueDAO, "countNewSince").mockResolvedValue(value ?? 0);
    const claim = spyOn(alertRuleDAO, "claimFiring").mockResolvedValue(true);
    const publish = spyOn(natsStream, "publish").mockResolvedValue(
      undefined as never,
    );
    return { claim, publish };
  }
  const sent = (publish: { mock: { calls: unknown[][] } }) =>
    publish.mock.calls.map(
      ([, body]) =>
        JSON.parse(body as string) as {
          channel: typeof identity;
          notification: Record<string, unknown>;
        },
    );

  it("claims and publishes a breach to the rule's channels, by identity only", async () => {
    const { claim, publish } = sweep([{}]);

    await evaluateThresholdRules(appId, projectId);

    expect(claim).toHaveBeenCalledWith(
      ruleId,
      expect.any(String),
      expect.any(String),
    );
    expect(publish).toHaveBeenCalledWith(TOPICS.NOTIFY, expect.any(String), {
      msgID: expect.stringMatching(new RegExp(`^${ruleId}:.*:${channelId}$`)),
    });
    expect(sent(publish)).toEqual([
      {
        channel: identity,
        notification: expect.objectContaining({
          ruleName: "Errors",
          metric: "error_count",
          value: 3,
          threshold: 2,
          severity: "warning",
          appId,
        }),
      },
    ]);
  });

  it("compares below for lt, and each metric against its own source", async () => {
    const { publish } = sweep(
      [
        {
          name: "drop",
          metric: "event_count" as never,
          operator: "lt" as never,
          threshold: 5,
        },
        { name: "fatal", metric: "fatal_count" as never },
        { name: "issues", metric: "new_issue_count" as never },
        {
          name: "p95",
          metric: "latency" as never,
          threshold: 2.5,
          measurement: "duration" as never,
          percentile: 95 as never,
        },
      ],
      3,
    );

    await evaluateThresholdRules(appId, projectId);

    expect(
      sent(publish).map(({ notification }) => notification.ruleName),
    ).toEqual(["drop", "fatal", "issues", "p95"]);
    expect(metricsDAO.quantile).toHaveBeenCalledWith(
      expect.objectContaining({ metric: "duration", quantile: 95 }),
    );
    expect(issueDAO.countNewSince).toHaveBeenCalledWith(
      appId,
      expect.any(String),
    );
  });

  it("skips a rule in its cooldown, one not breached and a latency without samples, and publishes nothing when another sweep claimed the firing", async () => {
    {
      for (const [rules, value] of [
        [[{ lastTriggeredAt: new Date().toISOString() }, { threshold: 10 }], 3],
        [
          [
            {
              metric: "latency" as never,
              operator: "lt" as never,
              threshold: 50,
              measurement: "duration" as never,
              percentile: 95 as never,
            },
          ],
          null,
        ],
      ] as const) {
        const { claim, publish } = sweep([...rules], value);
        await evaluateThresholdRules(appId, projectId);
        expect(claim).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
      }
    }
    {
      mock.clearAllMocks();
      const { claim, publish } = sweep([{}]);
      claim.mockResolvedValue(false);

      await evaluateThresholdRules(appId, projectId);
      expect(claim).toHaveBeenCalledTimes(1);
      expect(publish).not.toHaveBeenCalled();
    }
  });

  it("sends a rule to its own channels without reading the project's, an all-channels rule to every project channel, and walks the app's rules a page at a time", async () => {
    {
      const { publish } = sweep([{ channels: [identity] }]);
      const identities = spyOn(alertChannelDAO, "listIdentities");

      await evaluateThresholdRules(appId, projectId);
      expect(sent(publish).map(({ channel }) => channel)).toEqual([identity]);
      expect(identities).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      const { publish } = sweep([{}]);
      const channels = Array.from({ length: 201 }, (_, i) => ({
        ...identity,
        id: `c-${String(i).padStart(3, "0")}`,
      }));
      const identities = spyOn(alertChannelDAO, "listIdentities")
        .mockResolvedValueOnce(channels.slice(0, 200))
        .mockResolvedValueOnce(channels.slice(200));

      await evaluateThresholdRules(appId, projectId);
      expect(identities.mock.calls.map(([, after]) => after)).toEqual([
        undefined,
        "c-199",
      ]);
      expect(publish).toHaveBeenCalledTimes(201);
    }
    {
      mock.clearAllMocks();
      sweep([]);
      const page = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({
          ...rule,
          id: `r-${String(from + i).padStart(3, "0")}`,
          threshold: 10,
        }));
      const listEnabled = spyOn(alertRuleDAO, "listEnabled")
        .mockResolvedValueOnce(page(0, 200) as never)
        .mockResolvedValueOnce(page(200, 1) as never);

      await evaluateThresholdRules(appId, projectId);
      expect(listEnabled.mock.calls.map(([, , after]) => after)).toEqual([
        undefined,
        "r-199",
      ]);
    }
  });

  it("releases the claim when the project has no channel or the publish fails, so the next sweep retries", async () => {
    {
      const { publish } = sweep([
        { lastTriggeredAt: "2026-01-01T00:00:00.000Z" },
      ]);
      spyOn(alertChannelDAO, "listIdentities").mockResolvedValue([]);
      const release = spyOn(alertRuleDAO, "recordTriggered").mockResolvedValue(
        undefined as never,
      );
      spyOn(console, "error").mockReturnValue();

      await evaluateThresholdRules(appId, projectId);
      expect(publish).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledWith(ruleId, "2026-01-01T00:00:00.000Z");
    }
    {
      mock.clearAllMocks();
      const { publish } = sweep([
        { lastTriggeredAt: "2026-01-01T00:00:00.000Z" },
      ]);
      publish.mockRejectedValue(new Error("NATS down"));
      const release = spyOn(alertRuleDAO, "recordTriggered").mockResolvedValue(
        undefined as never,
      );
      spyOn(console, "error").mockReturnValue();

      await evaluateThresholdRules(appId, projectId);
      expect(release).toHaveBeenCalledWith(ruleId, "2026-01-01T00:00:00.000Z");
    }
  });
});
