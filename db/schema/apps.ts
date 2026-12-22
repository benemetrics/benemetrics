import {
  check,
  boolean,
  foreignKey,
  index,
  jsonb,
  pgTable,
  pgView,
  QueryBuilder,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { sql, type SQL } from "drizzle-orm/sql";
import { eq } from "drizzle-orm";
import { isoTimestamp } from "./timestamps";
import type { AiConfig, LogConfig, Platform } from "shared/apps";
import { projects } from "./project";

export const apps = pgTable(
  "apps",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    active: boolean("active").notNull().default(true),
    name: text("name").notNull(),
    platform: text("platform").$type<Platform>().notNull(),
    allowedOrigins: text("allowed_origins")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    repoUrl: text("repo_url"),
    repoBranch: text("repo_branch"),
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
    index().on(t.projectId, t.id),
    unique().on(t.id, t.platform),
    check(
      "apps_platform",
      sql`${t.platform} in ('frontend', 'backend', 'mobile', 'service', 'ai')`,
    ),
    check(
      "apps_allowed_origins_frontend",
      sql`${t.platform} = 'frontend' or cardinality(${t.allowedOrigins}) = 0`,
    ),
  ],
);

export const activeApps = pgView("active_apps").as((qb) =>
  qb.select().from(apps).where(eq(apps.active, true)),
);

export const appServices = pgTable(
  "app_services",
  {
    appId: uuid("app_id").primaryKey(),
    platform: text("platform").notNull().default("service"),
    logConfig: jsonb("log_config").$type<LogConfig>(),
  },
  (t) => [
    foreignKey({
      columns: [t.appId, t.platform],
      foreignColumns: [apps.id, apps.platform],
    }).onDelete("cascade"),
    check("app_services_platform", sql`${t.platform} = 'service'`),
  ],
);

export const appAi = pgTable(
  "app_ai",
  {
    appId: uuid("app_id").primaryKey(),
    platform: text("platform").notNull().default("ai"),
    aiConfig: jsonb("ai_config").$type<AiConfig>(),
  },
  (t) => [
    foreignKey({
      columns: [t.appId, t.platform],
      foreignColumns: [apps.id, apps.platform],
    }).onDelete("cascade"),
    check("app_ai_platform", sql`${t.platform} = 'ai'`),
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

export const hexKey = (key: SQL | typeof apps.publicKey | typeof activeApps.publicKey) =>
  sql<string>`replace(${key}::text, '-', '')`;

export const appPublicFields = {
  id: apps.id,
  name: apps.name,
  projectId: apps.projectId,
  platform: apps.platform,
  allowedOrigins: apps.allowedOrigins,
  repoUrl: apps.repoUrl,
  repoBranch: apps.repoBranch,
  publicKey: hexKey(apps.publicKey),
  updatedAt: apps.updatedAt,
};

export const appKeyFields = {
  id: apps.id,
  publicKey: hexKey(apps.publicKey),
  tokenHash: sql<string | null>`${new QueryBuilder()
    .select({ tokenHash: appSdks.tokenHash })
    .from(appSdks)
    .where(eq(appSdks.appId, apps.id))}`,
};

export const appServiceFields = {
  logConfig: appServices.logConfig,
};

export type AppInsert = typeof apps.$inferInsert;
export type AppKeys = {
  id: string;
  publicKey: string;
  tokenHash: string | null;
};
