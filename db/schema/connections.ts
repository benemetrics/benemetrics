import { pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import { projects } from "./project";

export const connections = pgTable(
  "connections",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    name: text("name").notNull(),
    type: text("type").$type<"linear" | "jira">().notNull(),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  () => [uniqueIndex("connections_one_tracker").on(sql`(true)`)],
);

export const connectionLinearSecrets = pgTable("connection_linear_secrets", {
  connectionId: uuid("connection_id")
    .primaryKey()
    .references(() => connections.id, { onDelete: "cascade" }),
  apiKey: text("api_key").notNull(),
});

export const connectionJiraConfig = pgTable("connection_jira_config", {
  connectionId: uuid("connection_id")
    .primaryKey()
    .references(() => connections.id, { onDelete: "cascade" }),
  siteUrl: text("site_url").notNull(),
  email: text("email").notNull(),
});

export const connectionJiraSecrets = pgTable("connection_jira_secrets", {
  connectionId: uuid("connection_id")
    .primaryKey()
    .references(() => connections.id, { onDelete: "cascade" }),
  apiToken: text("api_token").notNull(),
});

export const projectTrackerLinks = pgTable("project_tracker_links", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id")
    .notNull()
    .references(() => connections.id, { onDelete: "cascade" }),
  externalId: text("external_id").notNull(),
  externalKey: text("external_key").notNull(),
  issueTypeId: text("issue_type_id"),
});
