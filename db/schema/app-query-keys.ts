import { pgTable, text, uuid } from "drizzle-orm/pg-core";
import { apps } from "./apps";
import { isoTimestamp } from "./timestamps";

export const appQueryKeys = pgTable("app_query_keys", {
  appId: uuid("app_id")
    .primaryKey()
    .references(() => apps.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  tokenPrefix: text("token_prefix").notNull(),
  lastUsedAt: isoTimestamp("last_used_at"),
});
