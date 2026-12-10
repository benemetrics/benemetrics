import { describe, expect, it } from "bun:test";
import type { MetricSummary } from "shared/metric-cards";
import { cardValue, findSummary, formatCardValue, positionBetween } from "@/lib/metric-cards";

const row: MetricSummary = {
  metric: "jobs_total",
  dimension: null,
  count: 0,
  mean: 0,
  p50: 0,
  p75: 0,
  p95: 0,
  p99: 0,
  latest: 0,
  increase: 0,
};

describe("cardValue", () => {
  it("picks the card's summary, per minute over 24 hours", () => {
    expect(cardValue({ summary: "per_minute" }, { ...row, count: 2880 })).toBe(2);
    expect(cardValue({ summary: "increase_per_minute" }, { ...row, increase: 720 })).toBe(0.5);
    expect(cardValue({ summary: "p75" }, { ...row, p75: 42 })).toBe(42);
    expect(cardValue({ summary: "latest" }, { ...row, latest: 7 })).toBe(7);
  });

  it("is null without samples", () => {
    expect(cardValue({ summary: "p75" }, undefined)).toBeNull();
  });
});

describe("formatCardValue", () => {
  it("formats durations, ratios and numbers", () => {
    expect(formatCardValue({ format: "duration", suffix: "" }, 380.4)).toBe("380 ms");
    expect(formatCardValue({ format: "duration", suffix: "" }, 2512)).toBe("2.51 s");
    expect(formatCardValue({ format: "percent", suffix: "" }, 0.01234)).toBe("1.23%");
    expect(formatCardValue({ format: "number", suffix: "req" }, 1234)).toBe("1.23K req");
    expect(formatCardValue({ format: "number", suffix: "" }, 0.05)).toBe("0.05");
    expect(formatCardValue({ format: "number", suffix: "" }, 123)).toBe("123");
  });

  it("shows a dash without a value", () => {
    expect(formatCardValue({ format: "number", suffix: "°C" }, null)).toBe("—");
  });
});

describe("positionBetween", () => {
  it("lands between the new neighbours", () => {
    expect(positionBetween(undefined, undefined)).toBe(1);
    expect(positionBetween(3, undefined)).toBe(4);
    expect(positionBetween(undefined, 1)).toBe(0);
    expect(positionBetween(1, 2)).toBe(1.5);
  });
});

describe("findSummary", () => {
  it("matches the metric and the dimension, null being every dimension", () => {
    const all = { ...row };
    const a = { ...row, dimension: 'queue="a"' };
    const rows = [a, all];
    expect(findSummary(rows, { metric: "jobs_total", dimension: null })).toBe(all);
    expect(findSummary(rows, { metric: "jobs_total", dimension: 'queue="a"' })).toBe(a);
    expect(findSummary(rows, { metric: "other", dimension: null })).toBeUndefined();
  });
});
