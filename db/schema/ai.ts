import { check, integer, pgTable, real, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { apps } from "./apps";

export const appAiSettings = pgTable(
  "app_ai_settings",
  {
    appId: uuid("app_id")
      .primaryKey()
      .references(() => apps.id, { onDelete: "cascade" }),
    dailyLimit: integer("daily_limit"),
    autoMinRate: real("auto_min_rate"),
  },
  (t) => [
    check(
      "app_ai_settings_rate_needs_limit",
      sql`${t.autoMinRate} is null or ${t.dailyLimit} is not null`,
    ),
    check(
      "app_ai_settings_positive",
      sql`(${t.dailyLimit} is null or ${t.dailyLimit} > 0) and (${t.autoMinRate} is null or ${t.autoMinRate} > 0)`,
    ),
  ],
);
