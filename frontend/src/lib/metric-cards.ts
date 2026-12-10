import type { MetricCard, MetricSummary } from "shared/metric-cards";

// Cards cover the last 24 hours.
const WINDOW_MINUTES = 24 * 60;

export const findSummary = (
  rows: MetricSummary[],
  card: Pick<MetricCard, "metric" | "dimension">,
) => rows.find((row) => row.metric === card.metric && row.dimension === card.dimension);

/** The card's number, or null when its metric had no samples. */
export function cardValue(
  card: Pick<MetricCard, "summary">,
  summary: MetricSummary | undefined,
): number | null {
  if (!summary) return null;
  switch (card.summary) {
    case "per_minute":
      return summary.count / WINDOW_MINUTES;
    case "increase_per_minute":
      return summary.increase / WINDOW_MINUTES;
    default:
      return summary[card.summary];
  }
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });

export function formatCardValue(
  card: Pick<MetricCard, "format" | "suffix">,
  value: number | null,
): string {
  if (value === null) return "—";
  switch (card.format) {
    case "duration":
      return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(2)} s`;
    case "percent":
      return `${Math.round(value * 10_000) / 100}%`;
    case "number":
      return card.suffix ? `${compact.format(value)} ${card.suffix}` : compact.format(value);
  }
}

/** A position between two neighbours, so a move rewrites only the moved card. */
export function positionBetween(before: number | undefined, after: number | undefined): number {
  if (before === undefined) return after === undefined ? 1 : after - 1;
  return after === undefined ? before + 1 : (before + after) / 2;
}
