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
import { sql, type SQL } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import type { LogConfig, ScrapeConfig } from "shared/apps";

export const apps = pgTable(
  "apps",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    // No foreign key: the project delete route deletes the project at once,
    // and its job deletes the apps left behind a page at a time, returning
    // their keys. Every read of an app joins its project (or its links), so
    // an app whose project is gone is dead from the delete on. `create`
    // locks the project row, so no app is added to a project being deleted.
    projectId: uuid("project_id").notNull(),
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
  (t) => [
    // A project's apps a page at a time, oldest first.
    index().on(t.projectId, t.id),
    unique().on(t.id, t.platform),
    check(
      "apps_platform",
      sql`${t.platform} in ('frontend', 'backend', 'mobile', 'service')`,
    ),
  ],
);

export const appServices = pgTable(
  "app_services",
  {
    appId: uuid("app_id").primaryKey(),
    platform: text("platform").notNull().default("service"),
    logConfig: jsonb("log_config").$type<LogConfig>(),
    scrapeConfig: jsonb("scrape_config").$type<ScrapeConfig>(),
    scrapedAt: isoTimestamp("scraped_at"),
  },
  (t) => [
    foreignKey({
      columns: [t.appId, t.platform],
      foreignColumns: [apps.id, apps.platform],
    }).onDelete("cascade"),
    check("app_services_platform", sql`${t.platform} = 'service'`),
  ],
);

export const appSdks = pgTable(
  "app_sdks",
  {
    appId: uuid("app_id").primaryKey(),
    platform: text("platform").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    tokenPrefix: text("token_prefix").notNull(),
    lastUsedAt: isoTimestamp("last_used_at"),
  },
  (t) => [
    foreignKey({
      columns: [t.appId, t.platform],
      foreignColumns: [apps.id, apps.platform],
    }).onDelete("cascade"),
    check(
      "app_sdks_platform",
      sql`${t.platform} in ('frontend', 'backend', 'mobile')`,
    ),
  ],
);

export const hexKey = (key: SQL | typeof apps.publicKey) =>
  sql<string>`replace(${key}::text, '-', '')`;

export const appPublicFields = {
  id: apps.id,
  name: apps.name,
  projectId: apps.projectId,
  platform: apps.platform,
  publicKey: hexKey(apps.publicKey),
  updatedAt: apps.updatedAt,
};

export const appKeyFields = {
  id: apps.id,
  publicKey: hexKey(apps.publicKey),
  tokenHash: sql<
    string | null
  >`(select ${appSdks.tokenHash} from ${appSdks} where ${appSdks.appId} = ${apps.id})`,
};

export const appServiceFields = {
  logConfig: appServices.logConfig,
  scrapeConfig: appServices.scrapeConfig,
};

export type AppInsert = typeof apps.$inferInsert;
export type AppKeys = {
  id: string;
  publicKey: string;
  tokenHash: string | null;
};
