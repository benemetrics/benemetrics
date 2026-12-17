import { jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import type { AlertChannelType } from "backend/protocol/alerting";

export const alertConnections = pgTable("alert_connections", {
  id: uuid("id")
    .default(sql`uuidv7()`)
    .primaryKey(),
  name: text("name").notNull(),
  type: text("type").$type<AlertChannelType>().notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  secrets: jsonb("secrets").$type<Record<string, string>>().notNull().default({}),
  updatedAt: isoTimestamp("updated_at")
    .notNull()
    .default(sql`now()`)
    .$onUpdate(() => sql`now()`),
});
