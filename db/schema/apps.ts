import { pgTable, text, uuid, index, jsonb } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import { projects } from "./project";
import type { LogConfig, ScrapeConfig } from "shared/apps";

export const apps = pgTable(
  "apps",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: text("platform").notNull(),
    publicKey: uuid("public_key")
      .default(sql`gen_random_uuid()`)
      .notNull()
      .unique(),
    logConfig: jsonb("log_config").$type<LogConfig>(),
    scrapeConfig: jsonb("scrape_config").$type<ScrapeConfig>(),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  (t) => [index().on(t.projectId)],
);

export const appPublicFields = {
  id: apps.id,
  name: apps.name,
  projectId: apps.projectId,
  platform: apps.platform,
  // Stored as native uuid; the DSN, lookups and API all use the dashless
  // hex form, so format on the way out (`to_char` has no uuid support).
  publicKey: sql<string>`replace(${apps.publicKey}::text, '-', '')`,
  logConfig: apps.logConfig,
  scrapeConfig: apps.scrapeConfig,
  updatedAt: apps.updatedAt,
};

export type AppInsert = typeof apps.$inferInsert;
