import {
  boolean, check, date, index,
  integer, jsonb, pgTable, real,
  text, uuid,
} from "drizzle-orm/pg-core";
import type { SuggestionRef } from "shared/ai";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import { apps } from "./apps";
import { issues } from "./issues";

export const appAiSettings = pgTable(
  "app_ai_settings",
  {
    appId: uuid("app_id")
      .primaryKey()
      .references(() => apps.id, { onDelete: "cascade" }),
    dailyLimit: integer("daily_limit"),
    autoMinRate: real("auto_min_rate"),
    quotaDay: date("quota_day", { mode: "string" }),
    quotaUsed: integer("quota_used").notNull().default(0),
    sendSource: boolean("send_source").notNull().default(true),
  },
  (t) => [
    check(
      "app_ai_settings_rate_needs_limit",
      sql`${t.autoMinRate} is null or ${t.dailyLimit} is not null`,
    ),
    check("app_ai_settings_quota_used", sql`${t.quotaUsed} >= 0`),
    check(
      "app_ai_settings_positive",
      sql`(${t.dailyLimit} is null or ${t.dailyLimit} > 0) and (${t.autoMinRate} is null or ${t.autoMinRate} > 0)`,
    ),
  ],
);

export const issueSuggestions = pgTable(
  "issue_suggestions",
  {
    issueId: uuid("issue_id")
      .primaryKey()
      .references(() => issues.id, { onDelete: "cascade" }),
    generationId: uuid("generation_id").notNull().default(sql`uuidv7()`),
    failed: boolean("failed").notNull().default(false),
    text: text("text"),
    model: text("model"),
    refs: jsonb("refs").$type<SuggestionRef[]>(),
    commit: text("commit"),
    error: text("error"),
    createdAt: isoTimestamp("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index().on(t.createdAt)],
);

export const aiConnection = pgTable(
  "ai_connection",
  {
    id: boolean("id").primaryKey().default(true),
    baseUrl: text("base_url").notNull(),
    model: text("model").notNull(),
    apiKey: text("api_key"),
  },
  (t) => [check("ai_connection_single", sql`${t.id}`)],
);
