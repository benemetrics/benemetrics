import { db } from "db";
import { apps } from "db/schema/apps";
import { metricCards, metricCardPublicFields } from "db/schema/metric-cards";
import { and, asc, count, eq, lt, max, sql } from "drizzle-orm";
import { MAX_LIMIT } from "../cursor";
import {
  defaultMetricCards,
  type CardFormat,
  type CardSummary,
  type MetricCardSpec,
} from "shared/metric-cards";

export const metricCardDAO = {
  list: (appId: string) =>
    db
      .select(metricCardPublicFields)
      .from(metricCards)
      .where(eq(metricCards.appId, appId))
      .orderBy(asc(metricCards.position), asc(metricCards.id))
      .limit(MAX_LIMIT),

  // Appends the card; no row when the app already has 12. Concurrent adds
  // each count the cards before any commits, so together they can pass 12.
  create: (appId: string, spec: MetricCardSpec) =>
    db
      .insert(metricCards)
      .select(
        db
          .select({
            appId: sql<string>`${appId}::uuid`.as("app_id"),
            position:
              sql<number>`coalesce(${max(metricCards.position)}, 0) + 1`.as(
                "position",
              ),
            label: sql<string>`${spec.label}::text`.as("label"),
            metric: sql<string>`${spec.metric}::text`.as("metric"),
            dimension: sql<string | null>`${spec.dimension}::text`.as(
              "dimension",
            ),
            summary: sql<CardSummary>`${spec.summary}::text`.as("summary"),
            format: sql<CardFormat>`${spec.format}::text`.as("format"),
            suffix: sql<string>`${spec.suffix}::text`.as("suffix"),
          })
          .from(metricCards)
          .where(eq(metricCards.appId, appId))
          .having(lt(count(), 12)),
      )
      .returning(metricCardPublicFields)
      .then(([row]) => row),

  update: (
    appId: string,
    id: string,
    patch: Partial<MetricCardSpec & { position: number }>,
  ) =>
    db
      .update(metricCards)
      .set({ ...patch, updatedAt: sql`now()` })
      .where(and(eq(metricCards.appId, appId), eq(metricCards.id, id)))
      .returning(metricCardPublicFields)
      .then(([row]) => row),

  delete: (appId: string, id: string) =>
    db
      .delete(metricCards)
      .where(and(eq(metricCards.appId, appId), eq(metricCards.id, id))),

  // One statement: drops the app's cards and inserts its platform's
  // defaults, read from the app row itself.
  reset: (appId: string) => {
    const gone = db
      .$with("gone")
      .as(
        db
          .delete(metricCards)
          .where(eq(metricCards.appId, appId))
          .returning({ id: metricCards.id }),
      );
    const defaults = db.$with("defaults").as(
      db
        .select({
          card: sql`jsonb_array_elements(${JSON.stringify(
            Object.fromEntries(
              Object.entries(defaultMetricCards).map(([platform, cards]) => [
                platform,
                cards.map((card, index) => ({ ...card, position: index + 1 })),
              ]),
            ),
          )}::text::jsonb -> ${apps.platform})`.as("card"),
        })
        .from(apps)
        .where(eq(apps.id, appId)),
    );
    return db
      .with(gone, defaults)
      .insert(metricCards)
      .select(
        db
          .select({
            appId: apps.id,
            position: sql<number>`(${defaults.card}->>'position')::int`.as("position"),
            label: sql<string>`${defaults.card}->>'label'`.as("label"),
            metric: sql<string>`${defaults.card}->>'metric'`.as("metric"),
            dimension: sql<string | null>`${defaults.card}->>'dimension'`.as(
              "dimension",
            ),
            summary: sql<CardSummary>`${defaults.card}->>'summary'`.as("summary"),
            format: sql<CardFormat>`${defaults.card}->>'format'`.as("format"),
            suffix: sql<string>`${defaults.card}->>'suffix'`.as("suffix"),
          })
          .from(apps)
          .crossJoin(defaults)
          .where(eq(apps.id, appId)),
      )
      .returning(metricCardPublicFields)
      .then((rows) => rows.sort((a, b) => a.position - b.position));
  },
};
