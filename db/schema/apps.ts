import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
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
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  // (id, platform) is the target of each platform table's foreign key.
  (t) => [index().on(t.projectId), unique().on(t.id, t.platform)],
);

// Service apps' own state, kept out of `apps` so each platform's tables grow
// independently. The foreign key carries the platform, pinned to 'service' by
// the check, so only a service app can have a row; the platform never changes
// after creation. A service app without a row has neither setup yet.
export const appServices = pgTable(
  "app_services",
  {
    appId: uuid("app_id").primaryKey(),
    platform: text("platform").notNull().default("service"),
    logConfig: jsonb("log_config").$type<LogConfig>(),
    scrapeConfig: jsonb("scrape_config").$type<ScrapeConfig>(),
  },
  (t) => [
    foreignKey({
      columns: [t.appId, t.platform],
      foreignColumns: [apps.id, apps.platform],
    }).onDelete("cascade"),
    check("app_services_platform", sql`${t.platform} = 'service'`),
  ],
);

export const appPublicFields = {
  id: apps.id,
  name: apps.name,
  projectId: apps.projectId,
  platform: apps.platform,
  // Stored as native uuid; the DSN, lookups and API all use the dashless
  // hex form, so format on the way out (`to_char` has no uuid support).
  publicKey: sql<string>`replace(${apps.publicKey}::text, '-', '')`,
  updatedAt: apps.updatedAt,
};

export const appServiceFields = {
  logConfig: appServices.logConfig,
  scrapeConfig: appServices.scrapeConfig,
};

export type AppInsert = typeof apps.$inferInsert;
