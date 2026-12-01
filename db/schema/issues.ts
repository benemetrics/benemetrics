import { index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import { apps } from "./apps";

export const issues = pgTable(
  "issues",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").notNull().default("unresolved"),
    resolvedAt: isoTimestamp("resolved_at"),
    firstRelease: text("first_release"),
    lastSeen: isoTimestamp("last_seen").notNull(),
    createdAt: isoTimestamp("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    uniqueIndex().on(table.appId, table.fingerprint),
    index().on(table.appId, table.status, table.lastSeen),
    index().on(table.appId, table.createdAt),
    index().on(table.lastSeen),
  ],
);

export const issuePublicFields = {
  id: issues.id,
  appId: issues.appId,
  fingerprint: issues.fingerprint,
  status: issues.status,
  resolvedAt: issues.resolvedAt,
  firstRelease: issues.firstRelease,
  lastSeen: issues.lastSeen,
  createdAt: issues.createdAt,
};
