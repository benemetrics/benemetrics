import { pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";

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
  projectId: text("project_id").notNull(),
  projectKey: text("project_key").notNull(),
  issueTypeId: text("issue_type_id").notNull(),
});

export const connectionJiraSecrets = pgTable("connection_jira_secrets", {
  connectionId: uuid("connection_id")
    .primaryKey()
    .references(() => connections.id, { onDelete: "cascade" }),
  apiToken: text("api_token").notNull(),
});
