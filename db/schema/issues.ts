import {
  index,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";

export const issues = pgTable(
  "issues",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    // No foreign key: an app has any number of issues, so the app delete
    // job deletes them a page at a time after the app's row is gone. The
    // insert reads the app's row under a key-share lock, so no issue is
    // added to a deleted app.
    appId: uuid("app_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").notNull().default("unresolved"),
    resolvedAt: isoTimestamp("resolved_at"),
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

// Each release in which an event reopened the resolved issue. Kept apart from
// the issue's status: resolving or ignoring the issue later does not rewrite
// which releases it regressed in.
export const issueRegressions = pgTable(
  "issue_regressions",
  {
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    release: text("release").notNull(),
  },
  (table) => [primaryKey({ columns: [table.issueId, table.release] })],
);

export const issuePublicFields = {
  id: issues.id,
  appId: issues.appId,
  fingerprint: issues.fingerprint,
  status: issues.status,
  resolvedAt: issues.resolvedAt,
  lastSeen: issues.lastSeen,
  createdAt: issues.createdAt,
};
