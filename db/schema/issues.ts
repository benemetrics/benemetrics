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
import { apps } from "./apps";
import type { IssueStatus } from "shared/issues";

export const issues = pgTable(
  "issues",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    appId: uuid("app_id").notNull().references(() => apps.id),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").$type<IssueStatus>().notNull().default("unresolved"),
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
