import { boolean, index, pgTable, text, uuid } from "drizzle-orm/pg-core";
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
    active: boolean("active").notNull().default(true),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  // The admin project search: a name prefix, case-insensitive, in name
  // order. A btree in C collation serves the prefix as a range for any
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
