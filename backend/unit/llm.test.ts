import { describe, expect, it, spyOn } from "bun:test";
import { llmCallsDAO, metricsDAO } from "clickhouse";
import { scopeDAO } from "db/dao/permissions/scope";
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
  it("reads the app's calls with its filters, newest first", async () => {
    reach();
    const list = spyOn(llmCallsDAO, "list").mockResolvedValue([row(2)]);

    const response = await read(
      `calls?from=${from}&model=gpt-4o&status=error&userId=u1&feature=chat&release=1.0&environment=prod&kind=tool`,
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
      release: "1.0",
      environment: "prod",
      kind: "tool",
      limit: 20,
    });
  });

  it("answers a cursor when the page is full, and continues from it", async () => {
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
  });

  it("rejects a bad cursor, a missing start or a bad limit (400)", async () => {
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
  });

  it("is unreachable without access to the app", async () => {
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue(undefined);
    expect((await read(`calls?from=${from}`)).status).toBe(404);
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
    expect((await read(`usage?from=${from}&groupBy=secret`)).status).toBe(400);
  });
});

describe("LLM trace route", () => {
  it("reads one trace of the app", async () => {
    reach();
    const trace = spyOn(llmCallsDAO, "trace").mockResolvedValue([row(1)]);
    expect(await (await read("traces/abc")).json()).toEqual({ data: [row(1)] });
    expect(trace).toHaveBeenCalledWith(projectId, appId, "abc");
  });

  it("answers 404 for a trace the app has none of", async () => {
    reach();
    spyOn(llmCallsDAO, "trace").mockResolvedValue([]);
    expect((await read("traces/abc")).status).toBe(404);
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
