import {
  pgTable,
  text,
  integer,
  real,
  index,
  uniqueIndex,
  uuid,
  primaryKey,
  jsonb,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import type { FeatureFlagStatus, FeatureFlagType } from "shared/feature-flags";
import { projects } from "./project";

export const featureFlags = pgTable(
  "feature_flags",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    key: text("key").notNull(),
    description: text("description").default(""),
    type: text("type").$type<FeatureFlagType>().notNull(),
    value: text("value").notNull().default(""),
    status: text("status").$type<FeatureFlagStatus>().notNull().default("draft"),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    primaryMetric: text("primary_metric").notNull().default("conversion"),
    measurementVersion: text("measurement_version").notNull().default(""),
    // Every write sets it explicitly: it versions the OFREP ETag.
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (table) => [uniqueIndex().on(table.projectId, table.key)],
);

export type FeatureFlag = typeof featureFlags.$inferSelect;

export const flagVariants = pgTable(
  "flag_variants",
  {
    flagId: uuid("flag_id")
      .notNull()
      .references(() => featureFlags.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    value: jsonb("value").notNull(),
    // One decimal place is the contract: the UI sends 1-decimal weights
    // ("12.5", "1 in 250" → 0.4), so the column must not be integer.
    weight: real("weight").notNull(),
    position: integer("position").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.flagId, table.key] })],
);

export const segments = pgTable(
  "segments",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    name: text("name").notNull(),
    description: text("description").default(""),
    match: text("match").$type<"all" | "any">().notNull().default("all"),
  },
  (table) => [index().on(table.projectId)],
);

export const segmentRules = pgTable(
  "segment_rules",
  {
    segmentId: uuid("segment_id")
      .notNull()
      .references(() => segments.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    attribute: text("attribute").notNull(),
    operator: text("operator").notNull(),
    value: jsonb("value").notNull(),
  },
  (table) => [primaryKey({ columns: [table.segmentId, table.position] })],
);

export const flagSegments = pgTable(
  "flag_segments",
  {
    flagId: uuid("flag_id")
      .notNull()
      .references(() => featureFlags.id, { onDelete: "cascade" }),
    segmentId: uuid("segment_id")
      .notNull()
      .references(() => segments.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.flagId, table.segmentId] }),
    index().on(table.segmentId),
  ],
);

export type Segment = typeof segments.$inferSelect;
