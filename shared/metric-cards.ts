import type { Platform } from "./apps";

export const cardSummaries = [
  "p50",
  "p75",
  "p95",
  "p99",
  "mean",
  "latest",
  "per_minute",
  "increase_per_minute",
] as const;
export type CardSummary = (typeof cardSummaries)[number];

export const cardFormats = ["duration", "percent", "number"] as const;
export type CardFormat = (typeof cardFormats)[number];

/** What a card shows; `dimension: null` covers every dimension. */
export interface MetricCardSpec {
  label: string;
  metric: string;
  dimension: string | null;
  summary: CardSummary;
  format: CardFormat;
  suffix: string;
}

export interface MetricCard extends MetricCardSpec {
  id: string;
  position: number;
}

/** Every summary of one metric (and dimension) over a window. */
export interface MetricStats {
  count: number;
  mean: number;
  p50: number;
  p75: number;
  p95: number;
  p99: number;
  latest: number;
  increase: number;
}

const card = (
  label: string,
  metric: string,
  summary: CardSummary,
  format: CardFormat,
): MetricCardSpec => ({
  label,
  metric,
  dimension: null,
  summary,
  format,
  suffix: "",
});

// The cards an app starts with; they are copied into the app's own rows when
// the app is created or reset. A service app's metric names are its own.
export const defaultMetricCards: Record<Platform, MetricCardSpec[]> = {
  frontend: [
    card("LCP", "lcp", "p75", "duration"),
    card("INP", "inp", "p75", "duration"),
    card("CLS", "cls", "p75", "number"),
  ],
  mobile: [
    card("Cold start", "app_start_cold", "p75", "duration"),
    card("Warm start", "app_start_warm", "p75", "duration"),
    card("Slow frames", "frames_slow_rate", "mean", "percent"),
    card("Frozen frames", "frames_frozen_rate", "mean", "percent"),
  ],
  backend: [
    card("p95 latency", "duration", "p95", "duration"),
    card("Failure rate", "failure_rate", "mean", "percent"),
    card("Requests/min", "duration", "per_minute", "number"),
  ],
  service: [],
  ai: [
    card("Cost per call (USD)", "llm_cost", "mean", "number"),
    card("p95 latency", "llm_latency", "p95", "duration"),
    card("Tokens/min", "llm_tokens", "per_minute", "number"),
    card("Failure rate", "failure_rate", "mean", "percent"),
  ],
};
