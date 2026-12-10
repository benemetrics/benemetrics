import {
  check,
  doublePrecision,
  index,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import { apps } from "./apps";
import type { CardFormat, CardSummary } from "shared/metric-cards";

// The Performance tab's cards, one row per card, in `position` order (ties
// by id). An app's platform defaults are inserted with the app.
export const metricCards = pgTable(
  "metric_cards",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    position: doublePrecision("position").notNull(),
    label: text("label").notNull(),
    metric: text("metric").notNull(),
    dimension: text("dimension"),
    summary: text("summary").$type<CardSummary>().notNull(),
    format: text("format").$type<CardFormat>().notNull(),
    suffix: text("suffix").notNull().default(""),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    index().on(t.appId),
    check(
      "metric_cards_summary",
      sql`${t.summary} in ('p50', 'p75', 'p95', 'p99', 'mean', 'latest', 'per_minute', 'increase_per_minute')`,
    ),
    check(
      "metric_cards_format",
      sql`${t.format} in ('duration', 'percent', 'number')`,
    ),
  ],
);

export const metricCardPublicFields = {
  id: metricCards.id,
  position: metricCards.position,
  label: metricCards.label,
  metric: metricCards.metric,
  dimension: metricCards.dimension,
  summary: metricCards.summary,
  format: metricCards.format,
  suffix: metricCards.suffix,
};
