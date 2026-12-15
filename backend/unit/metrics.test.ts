/**
 * The app metrics routes: the read window, its step and bounds, and what
 * they ask ClickHouse for. The queries themselves are integration tested
 * (backend/tests/47).
 */
import { describe, expect, it, spyOn } from "bun:test";
import { metricsDAO } from "clickhouse";
import { scopeDAO } from "db/dao/permissions/scope";
import { autoStepSeconds } from "../routes/authenticated/metrics";
import { call, signIn } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const projectId = "0190f5a0-0000-7000-8000-000000000001";
const HOUR = 60 * 60 * 1000;
const from = "2026-12-09T00:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(from) + ms).toISOString();
const reach = () => {
  signIn();
  spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable: false });
};
const read = (path: string) =>
  call("GET", `/api/apps/${appId}/metrics/${path}`);

describe("autoStepSeconds", () => {
  it("buckets the window at 60 / 300 / 3600 seconds", () => {
    expect(autoStepSeconds(1 * HOUR)).toBe(60);
    expect(autoStepSeconds(6 * HOUR)).toBe(60);
    expect(autoStepSeconds(6 * HOUR + 1)).toBe(300);
    expect(autoStepSeconds(48 * HOUR)).toBe(300);
    expect(autoStepSeconds(48 * HOUR + 1)).toBe(3600);
  });
});

describe("metric series route", () => {
  it("reads the app's series at the window's step, with the metric's unit", async () => {
    reach();
    const series = spyOn(metricsDAO, "series").mockResolvedValue([]);

    expect(
      await (
        await read(
          `series?metric=lcp&dimension=GET%20%2F&from=${from}&to=${at(7 * HOUR)}`,
        )
      ).json(),
    ).toEqual({ metric: "lcp", unit: "millisecond", points: [] });
    expect(series).toHaveBeenCalledWith({
      metric: "lcp",
      projectId,
      appIds: [appId],
      dimension: "GET /",
      from,
      to: at(7 * HOUR),
      stepSeconds: 300,
      top: undefined,
    });

    await read(`series?metric=custom&stepSeconds=120&top=3`);
    expect(series.mock.calls[1]![0]).toMatchObject({
      stepSeconds: 120,
      top: 3,
    });
    expect(
      (await (await read("series?metric=custom")).json()) as { unit: string },
    ).toMatchObject({ unit: "none" });
  });

  it("rejects an inverted range, a step or top out of range, and a read past 10,000 buckets (400)", async () => {
    reach();
    const series = spyOn(metricsDAO, "series");
    for (const query of [
      `from=${at(60_000)}&to=${from}`,
      "stepSeconds=0",
      "stepSeconds=86401",
      "top=0",
      "top=101",
      // 7 days at 60s steps is 10,080 buckets.
      `from=${from}&to=${at(7 * 24 * HOUR)}&stepSeconds=60`,
      `from=${from}&to=${at(HOUR)}&stepSeconds=60&top=200`,
    ])
      expect((await read(`series?metric=duration&${query}`)).status).toBe(400);
    expect(series).not.toHaveBeenCalled();
  });
});

describe("metric breakdown route", () => {
  it("reads the app's top dimensions, ten by default", async () => {
    reach();
    const breakdown = spyOn(metricsDAO, "breakdown").mockResolvedValue([]);

    expect(await (await read("breakdown?metric=duration")).json()).toEqual({
      data: [],
    });
    expect(breakdown.mock.calls[0]![0]).toMatchObject({
      metric: "duration",
      projectId,
      appIds: [appId],
      limit: 10,
    });
    await read("breakdown?metric=duration&limit=100");
    expect(breakdown.mock.calls[1]![0]).toMatchObject({ limit: 100 });
  });

  it("rejects a limit out of 1..100 (400)", async () => {
    reach();
    for (const limit of [0, 101])
      expect(
        (await read(`breakdown?metric=duration&limit=${limit}`)).status,
      ).toBe(400);
  });
});

describe("metric summary route", () => {
  const cards = (value: unknown) =>
    `cards=${encodeURIComponent(JSON.stringify(value))}`;

  it("reads every card's pair in one call, a missing dimension being null", async () => {
    reach();
    const summary = spyOn(metricsDAO, "summary").mockResolvedValue([]);
    const response = await read(
      `summary?${cards([{ metric: "lcp" }, { metric: "jobs", dimension: 'queue="a"' }])}&from=${from}&to=${at(HOUR)}`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [] });
    expect(summary.mock.calls[0]![0]).toEqual({
      projectId,
      appId,
      cards: [
        { metric: "lcp", dimension: null },
        { metric: "jobs", dimension: 'queue="a"' },
      ],
      from,
      to: at(HOUR),
    });
  });

  it("takes the cards as Eden sends an array, one value per card", async () => {
    reach();
    const summary = spyOn(metricsDAO, "summary").mockResolvedValue([]);
    const query = [{ metric: "lcp" }, { metric: "inp", dimension: null }]
      .map((card) => `cards=${encodeURIComponent(JSON.stringify(card))}`)
      .join("&");
    expect((await read(`summary?${query}`)).status).toBe(200);
    expect(summary.mock.calls[0]![0].cards).toEqual([
      { metric: "lcp", dimension: null },
      { metric: "inp", dimension: null },
    ]);
  });

  it("rejects no cards, more than 12, a bad pair and an inverted range (400)", async () => {
    reach();
    const summary = spyOn(metricsDAO, "summary");
    for (const query of [
      cards([]),
      cards(Array.from({ length: 13 }, () => ({ metric: "x" }))),
      cards([{ metric: "" }]),
      cards([{ metric: "x", dimension: "d".repeat(201) }]),
      "cards=not-json",
      `${cards([{ metric: "x" }])}&from=${at(HOUR)}&to=${from}`,
    ])
      expect((await read(`summary?${query}`)).status).toBe(400);
    expect(summary).not.toHaveBeenCalled();
  });
});

describe("metric route access", () => {
  it("asks for a token (401) and access to the app (404)", async () => {
    for (const path of ["series", "breakdown"])
      expect((await read(`${path}?metric=duration`)).status).toBe(401);
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue(undefined);
    for (const path of ["series", "breakdown"])
      expect((await read(`${path}?metric=duration`)).status).toBe(404);
  });
});
