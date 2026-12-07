import { index, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";

export const projects = pgTable(
  "projects",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    // Kept by the app create and delete statements. A project holds at most
    // 200 apps, so every read of a project's apps is bounded.
    appCount: integer("app_count").notNull().default(0),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  // The admin project search: a name prefix, case-insensitive, in name
  // order. A btree in C collation serves `^@` (starts with) for any prefix
  // length, empty and one letter included, which a trigram index cannot.
  (t) => [
    index("projects_search_index").on(sql`lower(${t.name}) collate "C"`, t.id),
  ],
);

export const projectPublicFields = {
  id: projects.id,
  name: projects.name,
  description: projects.description,
  updatedAt: projects.updatedAt,
};

export type ProjectInsert = typeof projects.$inferInsert;
