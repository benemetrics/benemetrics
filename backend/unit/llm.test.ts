import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { llmCallsDAO, metricsDAO } from "clickhouse";
import { scopeDAO } from "db/dao/permissions/scope";
import { metrics, TOPICS } from "../nats";
import { call, signIn } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const projectId = "0190f5a0-0000-7000-8000-000000000001";
const from = "2026-12-09T00:00:00.000Z";
const reach = () => {
  signIn();
  spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: false });
};
const read = (path: string) => call("GET", `/api/apps/${appId}/llm/${path}`);

const row = (n: number) =>
  ({
    traceId: "t",
    spanId: `s${n}`,
    startedAt: `2026-12-09T00:0${n}:00.000Z`,
  }) as never;

describe("LLM calls route", () => {
  it("reads the app's calls with its filters newest first, answers a cursor when the page is full and continues from it, filters by a score or review, and rejects a bad cursor, missing start or bad limit (400), unreachable without access", async () => {
    {
      reach();
      const list = spyOn(llmCallsDAO, "list").mockResolvedValue([row(2)]);

      const response = await read(
        `calls?from=${from}&model=gpt-4o&status=error&userId=u1&feature=chat&source=checkout&release=1.0&environment=prod&kind=tool`,
      );

      expect(await response.json()).toEqual({ data: [row(2)], nextCursor: null });
      expect(list).toHaveBeenCalledWith({
        projectId,
        appId,
        from,
        model: "gpt-4o",
        status: "error",
        userId: "u1",
        feature: "chat",
        source: "checkout",
        release: "1.0",
        environment: "prod",
        kind: "tool",
        limit: 20,
      });
    }
    {
      mock.clearAllMocks();
      reach();
      const list = spyOn(llmCallsDAO, "list").mockResolvedValue([
        row(3),
        row(2),
        row(1),
      ]);

      const first = (await (await read(`calls?from=${from}&limit=2`)).json()) as {
        data: unknown[];
        nextCursor: string;
      };
      expect(first.data).toEqual([row(3), row(2)]);
      expect(list.mock.calls[0]![0]).toMatchObject({ limit: 2 });

      await read(`calls?from=${from}&limit=2&cursor=${first.nextCursor}`);
      expect(list.mock.calls[1]![0]).toMatchObject({
        cursor: { timestamp: "2026-12-09T00:02:00.000Z", id: "s2" },
      });
    }
    {
      mock.clearAllMocks();
      reach();
      const list = spyOn(llmCallsDAO, "list").mockResolvedValue([]);
      await read(`calls?from=${from}&score=thumb&maxScore=0.5&reviewed=false`);
      expect(list.mock.calls[0]![0]).toMatchObject({
        score: "thumb",
        maxScore: 0.5,
        reviewed: false,
      });
      await read(`calls?from=${from}&reviewed=true`);
      expect(list.mock.calls[1]![0]).toMatchObject({ reviewed: true });
      for (const query of ["maxScore=1", "score=a&maxScore=x", "reviewed=maybe"])
        expect((await read(`calls?from=${from}&${query}`)).status).toBe(400);
      expect(list).toHaveBeenCalledTimes(2);
    }
    {
      mock.clearAllMocks();
      reach();
      const list = spyOn(llmCallsDAO, "list");
      for (const query of [
        `from=${from}&cursor=nonsense`,
        `from=${from}&cursor=${Buffer.from('{"timestamp":"x","id":1}').toString("base64url")}`,
        "limit=5",
        `from=${from}&limit=0`,
        `from=${from}&limit=101`,
      ])
        expect((await read(`calls?${query}`)).status).toBe(400);
      expect(list).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn();
      spyOn(scopeDAO, "app").mockResolvedValue(undefined);
      expect((await read(`calls?from=${from}`)).status).toBe(404);
    }
  });
});

describe("LLM score route", () => {
  const score = { traceId: "t", spanId: "s", name: "review", value: false };
  const write = () => call("POST", `/api/apps/${appId}/llm/scores`, score);

  it("stores a reviewer's label as a human score, refusing a reader (403) and a source of the caller's choosing (400)", async () => {
    {
      signIn();
      spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: true });
      const push = spyOn(metrics, "push").mockReturnValue(undefined as never);
      expect((await write()).status).toBe(200);
      expect(push.mock.calls[0]![0]).toBe(TOPICS.LLM_SCORES);
      expect(push.mock.calls[0]![1]).toMatchObject([
        { projectId, appId, ...score, value: 0, source: "human" },
      ]);
    }
    {
      mock.clearAllMocks();
      reach();
      const push = spyOn(metrics, "push").mockReturnValue(undefined as never);
      expect((await write()).status).toBe(403);
      spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: true });
      expect(
        (
          await call("POST", `/api/apps/${appId}/llm/scores`, {
            ...score,
            source: "judge",
          })
        ).status,
      ).toBe(400);
      expect(push).not.toHaveBeenCalled();
    }
  });
});

describe("LLM calls by cost", () => {
  it("lists the costliest calls with no next page, and takes no cursor", async () => {
    reach();
    const list = spyOn(llmCallsDAO, "list").mockResolvedValue([
      row(3),
      row(2),
    ]);
    const page = (await (
      await read(`calls?from=${from}&sort=cost&limit=1`)
    ).json()) as { data: unknown[]; nextCursor: string | null };
    expect(page.data).toEqual([row(3)]);
    expect(page.nextCursor).toBeNull();
    expect(list.mock.calls[0]![0]).toMatchObject({ sort: "cost", limit: 1 });
    const cursor = Buffer.from('{"timestamp":"2026-12-09T00:02:00.000Z","id":"s2"}').toString("base64url");
    for (const query of [`sort=cost&cursor=${cursor}`, "sort=newest"])
      expect((await read(`calls?from=${from}&${query}`)).status).toBe(400);
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("LLM score trends route", () => {
  it("groups the scores as asked, by nothing by default", async () => {
    reach();
    const usage = spyOn(llmCallsDAO, "scoreUsage").mockResolvedValue([]);
    expect(await (await read(`scores/usage?from=${from}`)).json()).toEqual({
      data: [],
    });
    expect(usage).toHaveBeenLastCalledWith({
      projectId,
      appId,
      from,
      groupBy: "none",
      limit: 100,
    });
    await read(`scores/usage?from=${from}&groupBy=day`);
    expect(usage).toHaveBeenLastCalledWith({
      projectId,
      appId,
      from,
      groupBy: "day",
      limit: 100,
    });
    expect((await read(`scores/usage?from=${from}&groupBy=user`)).status).toBe(
      400,
    );
  });
});

describe("LLM flag arms route", () => {
  it("reads how each arm of a flag did, with the flag key as the app's caller gave it", async () => {
    reach();
    const arms = spyOn(llmCallsDAO, "arms").mockResolvedValue([]);
    expect(
      await (await read(`flags/new-prompt/arms?from=${from}`)).json(),
    ).toEqual({ data: [] });
    expect(arms).toHaveBeenLastCalledWith({
      projectId,
      appId,
      from,
      flag: "new-prompt",
    });
    await read(`flags/a%20b/arms?from=${from}&to=${from}`);
    expect(arms).toHaveBeenLastCalledWith({
      projectId,
      appId,
      from,
      to: from,
      flag: "a b",
    });
    expect((await read("flags/new-prompt/arms")).status).toBe(400);
  });
});

describe("LLM usage route", () => {
  it("groups the app's usage as asked, and by nothing by default", async () => {
    reach();
    const usage = spyOn(llmCallsDAO, "usage").mockResolvedValue([]);

    expect(await (await read(`usage?from=${from}`)).json()).toEqual({
      data: [],
    });
    expect(usage).toHaveBeenLastCalledWith({
      projectId,
      appId,
      from,
      groupBy: "none",
    });
    await read(`usage?from=${from}&to=${from}&groupBy=user&release=1.0`);
    expect(usage).toHaveBeenLastCalledWith({
      projectId,
      appId,
      from,
      to: from,
      release: "1.0",
      groupBy: "user",
    });
    await read(`usage?from=${from}&groupBy=source&source=checkout`);
    expect(usage).toHaveBeenLastCalledWith({
      projectId,
      appId,
      from,
      source: "checkout",
      groupBy: "source",
    });
    for (const groupBy of ["hour", "day"] as const) {
      await read(`usage?from=${from}&groupBy=${groupBy}`);
      expect(usage).toHaveBeenLastCalledWith({ projectId, appId, from, groupBy });
    }
    expect((await read(`usage?from=${from}&groupBy=secret`)).status).toBe(400);
  });
});

describe("LLM trace route", () => {
  it("reads one trace of the app, and answers 404 for one the app has none of", async () => {
    {
      reach();
      const trace = spyOn(llmCallsDAO, "trace").mockResolvedValue([row(1)]);
      expect(await (await read("traces/abc")).json()).toEqual({ data: [row(1)] });
      expect(trace).toHaveBeenCalledWith(projectId, appId, "abc");
    }
    {
      mock.clearAllMocks();
      reach();
      spyOn(llmCallsDAO, "trace").mockResolvedValue([]);
      expect((await read("traces/abc")).status).toBe(404);
    }
  });
});

describe("LLM metric units", () => {
  it("reads the latency series in milliseconds and tokens as counts", async () => {
    reach();
    spyOn(metricsDAO, "series").mockResolvedValue([]);
    for (const [metric, unit] of [
      ["llm_latency", "millisecond"],
      ["llm_tokens", "count"],
    ] as const)
      expect(
        (
          (await (
            await call(
              "GET",
              `/api/apps/${appId}/metrics/series?metric=${metric}&from=${from}`,
            )
          ).json()) as { unit: string }
        ).unit,
      ).toBe(unit);
  });
});
